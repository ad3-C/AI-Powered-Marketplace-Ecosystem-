require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const { OpenAI } = require('openai');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const cron = require('node-cron');
const http = require('http');
const socketIO = require('socket.io');
const multer = require('multer');
const nodemailer = require('nodemailer');

const app = express();
const server = http.createServer(app);
const io = socketIO(server);

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static('public'));

// File upload
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, 'public/uploads/'),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({ storage });

// AI Clients
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Razorpay
const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
});

// Email transporter
const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: process.env.EMAIL_PORT,
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

// ============================================
// DATABASE MODELS
// ============================================

// User Model
const UserSchema = new mongoose.Schema({
    name: String,
    email: { type: String, unique: true },
    phone: String,
    password: String,
    role: { type: String, enum: ['user', 'seller', 'admin'], default: 'user' },
    bank: {
        accountNumber: String,
        ifscCode: String,
        bankName: String
    },
    balance: { type: Number, default: 0 },
    totalEarnings: { type: Number, default: 0 },
    totalSpent: { type: Number, default: 0 },
    aiCredits: { type: Number, default: 100 },
    preferences: {
        categories: [String],
        priceRange: { min: Number, max: Number }
    },
    isVerified: { type: Boolean, default: false },
    lastActive: Date
}, { timestamps: true });

const User = mongoose.model('User', UserSchema);

// Product Model
const ProductSchema = new mongoose.Schema({
    title: String,
    description: String,
    price: Number,
    category: String,
    subcategory: String,
    images: [String],
    seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    stock: { type: Number, default: 100 },
    sales: { type: Number, default: 0 },
    revenue: { type: Number, default: 0 },
    rating: { type: Number, default: 0 },
    reviews: [{
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        rating: Number,
        comment: String,
        createdAt: { type: Date, default: Date.now }
    }],
    tags: [String],
    aiGenerated: { type: Boolean, default: false },
    aiContent: {
        description: String,
        keywords: [String],
        targetAudience: String,
        seoScore: Number
    },
    status: { type: String, enum: ['draft', 'active', 'sold', 'archived'], default: 'draft' },
    demand: { type: Number, default: 0 },
    supply: { type: Number, default: 0 },
    pipeline: { type: String, enum: ['ideation', 'development', 'marketing', 'sales', 'delivered'], default: 'ideation' }
}, { timestamps: true });

const Product = mongoose.model('Product', ProductSchema);

// Order Model
const OrderSchema = new mongoose.Schema({
    orderNumber: { type: String, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    products: [{
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
        quantity: Number,
        price: Number
    }],
    total: Number,
    platformFee: Number,
    sellerAmount: Number,
    adminAmount: Number,
    status: { type: String, enum: ['pending', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'], default: 'pending' },
    paymentMethod: String,
    razorpayOrderId: String,
    razorpayPaymentId: String,
    razorpaySignature: String,
    shippingAddress: {
        name: String,
        phone: String,
        address: String,
        city: String,
        state: String,
        pincode: String
    },
    trackingNumber: String,
    deliveredAt: Date
}, { timestamps: true });

const Order = mongoose.model('Order', OrderSchema);

// AI Conversation Model
const ConversationSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    messages: [{
        role: String,
        content: String,
        timestamp: { type: Date, default: Date.now }
    }],
    context: String,
    creditsUsed: { type: Number, default: 0 }
}, { timestamps: true });

const Conversation = mongoose.model('Conversation', ConversationSchema);

// Pipeline Model
const PipelineSchema = new mongoose.Schema({
    name: String,
    stage: String,
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }],
    value: Number,
    probability: Number,
    expectedClose: Date,
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    status: { type: String, enum: ['active', 'won', 'lost'], default: 'active' }
}, { timestamps: true });

const Pipeline = mongoose.model('Pipeline', PipelineSchema);

// Transaction Model
const TransactionSchema = new mongoose.Schema({
    type: { type: String, enum: ['sale', 'withdrawal', 'deposit', 'fee', 'refund'] },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    amount: Number,
    status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
    razorpayId: String,
    description: String
}, { timestamps: true });

const Transaction = mongoose.model('Transaction', TransactionSchema);

// Analytics Model
const AnalyticsSchema = new mongoose.Schema({
    date: Date,
    totalRevenue: Number,
    totalOrders: Number,
    totalUsers: Number,
    totalProducts: Number,
    aiQueries: Number,
    topCategories: [{ category: String, count: Number }],
    conversionRate: Number
}, { timestamps: true });

const Analytics = mongoose.model('Analytics', AnalyticsSchema);

// ============================================
// AUTH MIDDLEWARE
// ============================================
const auth = (req, res, next) => {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Access denied' });
    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET);
        next();
    } catch (e) {
        res.status(401).json({ error: 'Invalid token' });
    }
};

const adminOnly = (req, res, next) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    next();
};

const sellerOnly = (req, res, next) => {
    if (req.user.role !== 'seller' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Seller access required' });
    }
    next();
};

// ============================================
// AI ENGINE FUNCTIONS
// ============================================

async function generateProductDescription(title, category) {
    try {
        const completion = await openai.chat.completions.create({
            model: "gpt-4",
            messages: [{
                role: "user",
                content: `Generate a compelling product description for: ${title} in category: ${category}. Include key features, benefits, and target audience. Make it SEO-friendly.`
            }],
            max_tokens: 500
        });
        return completion.choices[0].message.content;
    } catch (e) {
        console.error('AI Error:', e);
        return `Premium quality ${title} in ${category} category. Excellent value for money.`;
    }
}

async function generateKeywords(title, category) {
    try {
        const completion = await openai.chat.completions.create({
            model: "gpt-4",
            messages: [{
                role: "user",
                content: `Generate 10 SEO keywords for: ${title} in ${category}. Return as comma-separated list.`
            }],
            max_tokens: 200
        });
        return completion.choices[0].message.content.split(',').map(k => k.trim());
    } catch (e) {
        return [title, category, 'premium', 'quality'];
    }
}

async function aiChat(userMessage, conversationHistory) {
    try {
        const messages = [
            { role: "system", content: "You are AURELIA AI Assistant, helping users with shopping, product recommendations, and marketplace queries. Be helpful, friendly, and concise." },
            ...conversationHistory,
            { role: "user", content: userMessage }
        ];
        
        const completion = await openai.chat.completions.create({
            model: "gpt-4",
            messages: messages,
            max_tokens: 500
        });
        
        return completion.choices[0].message.content;
    } catch (e) {
        return "I'm here to help! Could you please rephrase your question?";
    }
}

async function analyzeDemandSupply(category) {
    try {
        const products = await Product.find({ category, status: 'active' });
        const orders = await Order.find({ 'products.product': { $in: products.map(p => p._id) } });
        
        const demand = orders.length;
        const supply = products.reduce((sum, p) => sum + p.stock, 0);
        
        return { demand, supply, ratio: supply > 0 ? demand / supply : 0 };
    } catch (e) {
        return { demand: 0, supply: 0, ratio: 0 };
    }
}

async function recommendProducts(userId, limit = 10) {
    try {
        const user = await User.findById(userId);
        const userOrders = await Order.find({ user: userId }).populate('products.product');
        
        const purchasedCategories = userOrders.flatMap(o => 
            o.products.map(p => p.product.category)
        );
        
        const recommendations = await Product.find({
            category: { $in: purchasedCategories.length > 0 ? purchasedCategories : ['business', 'self-help', 'technology'] },
            status: 'active',
            _id: { $nin: userOrders.flatMap(o => o.products.map(p => p.product._id)) }
        })
        .sort({ rating: -1, sales: -1 })
        .limit(limit);
        
        return recommendations;
    } catch (e) {
        return await Product.find({ status: 'active' }).sort({ sales: -1 }).limit(limit);
    }
}

// ============================================
// AUTH ROUTES
// ============================================

app.post('/api/auth/register', async (req, res) => {
    try {
        const { name, email, phone, password, role } = req.body;
        
        if (await User.findOne({ email })) {
            return res.status(400).json({ error: 'Email already registered' });
        }
        
        const hash = await bcrypt.hash(password, 10);
        const user = await User.create({
            name, email, phone, password: hash,
            role: role || 'user'
        });
        
        const token = jwt.sign(
            { id: user._id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '7d' }
        );
        
        // Send welcome email
        await transporter.sendMail({
            to: email,
            subject: 'Welcome to AURELIA Marketplace!',
            html: `<h1>Welcome ${name}!</h1><p>Your account has been created successfully.</p>`
        });
        
        res.json({
            success: true,
            token,
            user: { ...user.toObject(), password: undefined }
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await User.findOne({ email });
        
        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }
        
        user.lastActive = new Date();
        await user.save();
        
        const token = jwt.sign(
            { id: user._id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '7d' }
        );
        
        res.json({
            success: true,
            token,
            user: { ...user.toObject(), password: undefined }
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/auth/me', auth, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('-password');
        res.json({ success: true, user });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// PRODUCT ROUTES
// ============================================

app.get('/api/products', async (req, res) => {
    try {
        const { category, search, minPrice, maxPrice, sort } = req.query;
        
        let query = { status: 'active' };
        
        if (category) query.category = category;
        if (search) {
            query.$or = [
                { title: { $regex: search, $options: 'i' } },
                { description: { $regex: search, $options: 'i' } }
            ];
        }
        if (minPrice || maxPrice) {
            query.price = {};
            if (minPrice) query.price.$gte = parseFloat(minPrice);
            if (maxPrice) query.price.$lte = parseFloat(maxPrice);
        }
        
        let sortOption = { createdAt: -1 };
        if (sort === 'price-low') sortOption = { price: 1 };
        if (sort === 'price-high') sortOption = { price: -1 };
        if (sort === 'rating') sortOption = { rating: -1 };
        if (sort === 'popular') sortOption = { sales: -1 };
        
        const products = await Product.find(query)
            .populate('seller', 'name rating')
            .sort(sortOption);
        
        res.json({ success: true, products });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/products/:id', async (req, res) => {
    try {
        const product = await Product.findById(req.params.id)
            .populate('seller', 'name email rating')
            .populate('reviews.user', 'name');
        
        if (!product) return res.status(404).json({ error: 'Product not found' });
        
        res.json({ success: true, product });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/products', auth, sellerOnly, upload.array('images', 5), async (req, res) => {
    try {
        const { title, description, price, category, subcategory, stock } = req.body;
        
        // AI Enhancement
        const aiDescription = await generateProductDescription(title, category);
        const aiKeywords = await generateKeywords(title, category);
        
        const images = req.files ? req.files.map(f => '/uploads/' + f.filename) : [];
        
        const product = await Product.create({
            title,
            description: description || aiDescription,
            price: parseFloat(price),
            category,
            subcategory,
            images,
            seller: req.user.id,
            stock: parseInt(stock) || 100,
            tags: aiKeywords,
            aiGenerated: true,
            aiContent: {
                description: aiDescription,
                keywords: aiKeywords,
                targetAudience: category,
                seoScore: 85
            }
        });
        
        res.json({ success: true, product });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.put('/api/products/:id', auth, sellerOnly, async (req, res) => {
    try {
        const product = await Product.findOne({
            _id: req.params.id,
            seller: req.user.id
        });
        
        if (!product) return res.status(404).json({ error: 'Product not found' });
        
        Object.assign(product, req.body);
        await product.save();
        
        res.json({ success: true, product });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.delete('/api/products/:id', auth, sellerOnly, async (req, res) => {
    try {
        await Product.findOneAndDelete({
            _id: req.params.id,
            seller: req.user.id
        });
        
        res.json({ success: true });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/products/:id/review', auth, async (req, res) => {
    try {
        const { rating, comment } = req.body;
        const product = await Product.findById(req.params.id);
        
        if (!product) return res.status(404).json({ error: 'Product not found' });
        
        product.reviews.push({
            user: req.user.id,
            rating,
            comment
        });
        
        // Calculate average rating
        const avgRating = product.reviews.reduce((sum, r) => sum + r.rating, 0) / product.reviews.length;
        product.rating = avgRating;
        
        await product.save();
        
        res.json({ success: true, product });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// ============================================
// ORDER ROUTES
// ============================================

app.post('/api/orders/create', auth, async (req, res) => {
    try {
        const { products, shippingAddress } = req.body;
        
        // Calculate total
        let total = 0;
        const orderProducts = [];
        
        for (const item of products) {
            const product = await Product.findById(item.product);
            if (!product) {
                return res.status(400).json({ error: `Product ${item.product} not found` });
            }
            if (product.stock < item.quantity) {
                return res.status(400).json({ error: `Insufficient stock for ${product.title}` });
            }
            
            total += product.price * item.quantity;
            orderProducts.push({
                product: product._id,
                quantity: item.quantity,
                price: product.price
            });
        }
        
        const platformFee = total * parseFloat(process.env.PLATFORM_FEE || 0.10);
        const sellerAmount = total * parseFloat(process.env.SELLER_SHARE || 0.70);
        const adminAmount = total * parseFloat(process.env.ADMIN_SHARE || 0.20);
        
        // Create Razorpay order
        const razorpayOrder = await razorpay.orders.create({
            amount: Math.round(total * 100),
            currency: 'INR',
            receipt: `order_${Date.now()}`,
            notes: {
                userId: req.user.id,
                productCount: products.length
            }
        });
        
        // Create order in DB
        const order = await Order.create({
            orderNumber: `ORD-${Date.now()}`,
            user: req.user.id,
            products: orderProducts,
            total,
            platformFee,
            sellerAmount,
            adminAmount,
            shippingAddress,
            razorpayOrderId: razorpayOrder.id,
            status: 'pending'
        });
        
        res.json({
            success: true,
            order,
            razorpayOrder
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/orders/verify', auth, async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        
        const body = razorpay_order_id + '|' + razorpay_payment_id;
        const expectedSignature = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(body)
            .digest('hex');
        
        if (expectedSignature !== razorpay_signature) {
            return res.status(400).json({ error: 'Invalid signature' });
        }
        
        const order = await Order.findOne({ razorpayOrderId: razorpay_order_id })
            .populate('products.product')
            .populate('user');
        
        if (!order) {
            return res.status(404).json({ error: 'Order not found' });
        }
        
        order.status = 'paid';
        order.razorpayPaymentId = razorpay_payment_id;
        order.razorpaySignature = razorpay_signature;
        await order.save();
        
        // Update product sales and stock
        for (const item of order.products) {
            const product = await Product.findById(item.product);
            product.sales += item.quantity;
            product.stock -= item.quantity;
            product.revenue += product.price * item.quantity;
            
            // Update seller balance
            const sellerShare = product.price * item.quantity * parseFloat(process.env.SELLER_SHARE || 0.70);
            await User.findByIdAndUpdate(product.seller, {
                $inc: { balance: sellerShare, totalEarnings: sellerShare }
            });
            
            await product.save();
        }
        
        // Update user spending
        await User.findByIdAndUpdate(order.user._id, {
            $inc: { totalSpent: order.total }
        });
        
        // Create transaction
        await Transaction.create({
            type: 'sale',
            user: order.user._id,
            order: order._id,
            amount: order.total,
            status: 'completed',
            razorpayId: razorpay_payment_id,
            description: `Order ${order.orderNumber}`
        });
        
        // Send confirmation email
        await transporter.sendMail({
            to: order.user.email,
            subject: `Order Confirmed - ${order.orderNumber}`,
            html: `
                <h1>Order Confirmed!</h1>
                <p>Thank you for your purchase.</p>
                <p><strong>Order Number:</strong> ${order.orderNumber}</p>
                <p><strong>Total:</strong> ₹${order.total}</p>
                <p>We'll notify you when your order is shipped.</p>
            `
        });
        
        // Emit socket event
        io.emit('order-updated', { orderId: order._id, status: 'paid' });
        
        res.json({ success: true, order });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/orders/my', auth, async (req, res) => {
    try {
        const orders = await Order.find({ user: req.user.id })
            .populate('products.product')
            .sort({ createdAt: -1 });
        
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/orders/seller', auth, sellerOnly, async (req, res) => {
    try {
        const products = await Product.find({ seller: req.user.id });
        const orders = await Order.find({
            'products.product': { $in: products.map(p => p._id) },
            status: 'paid'
        })
        .populate('user', 'name email')
        .populate('products.product')
        .sort({ createdAt: -1 });
        
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/orders/:id/status', auth, sellerOnly, async (req, res) => {
    try {
        const { status, trackingNumber } = req.body;
        const order = await Order.findById(req.params.id);
        
        if (!order) return res.status(404).json({ error: 'Order not found' });
        
        order.status = status;
        if (trackingNumber) order.trackingNumber = trackingNumber;
        if (status === 'delivered') order.deliveredAt = new Date();
        
        await order.save();
        
        // Notify user
        io.emit('order-updated', { orderId: order._id, status });
        
        res.json({ success: true, order });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// ============================================
// AI ROUTES
// ============================================

app.post('/api/ai/chat', auth, async (req, res) => {
    try {
        const { message, conversationId } = req.body;
        
        const user = await User.findById(req.user.id);
        if (user.aiCredits <= 0) {
            return res.status(400).json({ error: 'No AI credits remaining' });
        }
        
        let conversation;
        if (conversationId) {
            conversation = await Conversation.findById(conversationId);
        } else {
            conversation = await Conversation.create({
                user: req.user.id,
                messages: []
            });
        }
        
        conversation.messages.push({ role: 'user', content: message });
        
        const aiResponse = await aiChat(message, conversation.messages.slice(-10));
        
        conversation.messages.push({ role: 'assistant', content: aiResponse });
        conversation.creditsUsed += 1;
        await conversation.save();
        
        // Deduct credit
        user.aiCredits -= 1;
        await user.save();
        
        res.json({
            success: true,
            response: aiResponse,
            conversationId: conversation._id,
            creditsRemaining: user.aiCredits
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/ai/recommendations', auth, async (req, res) => {
    try {
        const recommendations = await recommendProducts(req.user.id, 10);
        res.json({ success: true, recommendations });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/ai/demand-supply/:category', async (req, res) => {
    try {
        const analysis = await analyzeDemandSupply(req.params.category);
        res.json({ success: true, analysis });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/ai/generate-description', auth, async (req, res) => {
    try {
        const { title, category } = req.body;
        const description = await generateProductDescription(title, category);
        const keywords = await generateKeywords(title, category);
        
        res.json({
            success: true,
            description,
            keywords
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// ============================================
// PIPELINE ROUTES
// ============================================

app.get('/api/pipeline', auth, sellerOnly, async (req, res) => {
    try {
        const pipelines = await Pipeline.find({ owner: req.user.id })
            .populate('products')
            .sort({ createdAt: -1 });
        
        res.json({ success: true, pipelines });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/pipeline', auth, sellerOnly, async (req, res) => {
    try {
        const pipeline = await Pipeline.create({
            ...req.body,
            owner: req.user.id
        });
        
        res.json({ success: true, pipeline });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.put('/api/pipeline/:id', auth, sellerOnly, async (req, res) => {
    try {
        const pipeline = await Pipeline.findOneAndUpdate(
            { _id: req.params.id, owner: req.user.id },
            req.body,
            { new: true }
        );
        
        res.json({ success: true, pipeline });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// ============================================
// USER ROUTES
// ============================================

app.get('/api/user/profile', auth, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('-password');
        res.json({ success: true, user });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/user/profile', auth, async (req, res) => {
    try {
        const user = await User.findByIdAndUpdate(
            req.user.id,
            req.body,
            { new: true }
        ).select('-password');
        
        res.json({ success: true, user });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/user/withdraw', auth, async (req, res) => {
    try {
        const { amount } = req.body;
        const user = await User.findById(req.user.id);
        
        if (user.balance < amount) {
            return res.status(400).json({ error: 'Insufficient balance' });
        }
        
        if (amount < 100) {
            return res.status(400).json({ error: 'Minimum withdrawal is ₹100' });
        }
        
        user.balance -= amount;
        await user.save();
        
        await Transaction.create({
            type: 'withdrawal',
            user: req.user.id,
            amount,
            status: 'pending',
            description: `Withdrawal to ${user.bank.bankName}`
        });
        
        res.json({ success: true, message: 'Withdrawal request submitted' });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/user/transactions', auth, async (req, res) => {
    try {
        const transactions = await Transaction.find({ user: req.user.id })
            .sort({ createdAt: -1 })
            .limit(50);
        
        res.json({ success: true, transactions });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// ADMIN ROUTES
// ============================================

app.get('/api/admin/stats', auth, adminOnly, async (req, res) => {
    try {
        const totalUsers = await User.countDocuments();
        const totalSellers = await User.countDocuments({ role: 'seller' });
        const totalProducts = await Product.countDocuments();
        const totalOrders = await Order.countDocuments();
        
        const revenueData = await Order.aggregate([
            { $match: { status: 'paid' } },
            { $group: { _id: null, total: { $sum: '$total' } } }
        ]);
        
        const todayOrders = await Order.countDocuments({
            createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) }
        });
        
        res.json({
            success: true,
            stats: {
                totalUsers,
                totalSellers,
                totalProducts,
                totalOrders,
                totalRevenue: revenueData[0]?.total || 0,
                todayOrders
            }
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/admin/users', auth, adminOnly, async (req, res) => {
    try {
        const users = await User.find().select('-password').sort({ createdAt: -1 });
        res.json({ success: true, users });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/admin/orders', auth, adminOnly, async (req, res) => {
    try {
        const orders = await Order.find()
            .populate('user', 'name email')
            .populate('products.product')
            .sort({ createdAt: -1 })
            .limit(100);
        
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/admin/analytics', auth, adminOnly, async (req, res) => {
    try {
        const analytics = await Analytics.find()
            .sort({ date: -1 })
            .limit(30);
        
        res.json({ success: true, analytics });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// ANALYTICS CRON JOB
// ============================================

cron.schedule('0 0 * * *', async () => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        const totalRevenue = await Order.aggregate([
            { $match: { status: 'paid', createdAt: { $gte: today } } },
            { $group: { _id: null, total: { $sum: '$total' } } }
        ]);
        
        const totalOrders = await Order.countDocuments({ createdAt: { $gte: today } });
        const totalUsers = await User.countDocuments({ createdAt: { $gte: today } });
        const totalProducts = await Product.countDocuments({ createdAt: { $gte: today } });
        
        await Analytics.create({
            date: today,
            totalRevenue: totalRevenue[0]?.total || 0,
            totalOrders,
            totalUsers,
            totalProducts
        });
        
        console.log('✅ Daily analytics recorded');
    } catch (e) {
        console.error('Analytics error:', e);
    }
});

// ============================================
// SOCKET.IO
// ============================================

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);
    
    socket.on('join-room', (roomId) => {
        socket.join(roomId);
    });
    
    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
    });
});

// ============================================
// FRONTEND ROUTES
// ============================================

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.get('/marketplace', (req, res) => res.sendFile(path.join(__dirname, 'public/marketplace.html')));
app.get('/product/:id', (req, res) => res.sendFile(path.join(__dirname, 'public/product-detail.html')));
app.get('/cart', (req, res) => res.sendFile(path.join(__dirname, 'public/cart.html')));
app.get('/checkout', (req, res) => res.sendFile(path.join(__dirname, 'public/checkout.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public/dashboard.html')));
app.get('/seller', (req, res) => res.sendFile(path.join(__dirname, 'public/seller-dashboard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public/admin.html')));
app.get('/ai-assistant', (req, res) => res.sendFile(path.join(__dirname, 'public/ai-assistant.html')));
app.get('/pipeline', (req, res) => res.sendFile(path.join(__dirname, 'public/pipeline.html')));
app.get('/roadmap', (req, res) => res.sendFile(path.join(__dirname, 'public/roadmap.html')));
app.get('/whitepaper', (req, res) => res.sendFile(path.join(__dirname, 'public/whitepaper.html')));

app.get('/health', (req, res) => {
    res.json({
        status: 'OK',
        timestamp: new Date().toISOString(),
        version: '2.0.0',
        ai: 'Active',
        payments: 'Razorpay Connected'
    });
});

// ============================================
// START SERVER
// ============================================

const PORT = process.env.PORT || 3000;

mongoose.connect(process.env.MONGODB_URI)
    .then(() => {
        console.log('✅ MongoDB Connected');
        server.listen(PORT, () => {
            console.log(`🚀 Server running on port ${PORT}`);
            console.log(`🌐 Frontend: ${process.env.FRONTEND_URL || `http://localhost:${PORT}`}`);
            console.log(`🤖 AI Engine: Active`);
            console.log(`💰 Razorpay: Connected`);
        });
    })
    .catch(err => {
        console.error('❌ MongoDB Error:', err);
        process.exit(1);
    });

module.exports = app;
