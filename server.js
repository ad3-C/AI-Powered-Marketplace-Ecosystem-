require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const fs = require('fs');

const app = express();

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static('public'));

// ============================================
// JSON FILE DATABASE (MongoDB Replacement)
// ============================================
const DB_FILE = path.join(__dirname, 'database.json');

// Initialize database file if not exists
if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({
        users: [],
        products: [],
        orders: [],
        transactions: [],
        conversations: [],
        pipelines: [],
        analytics: []
    }, null, 2));
}

// Database helper functions
const db = {
    read: () => JSON.parse(fs.readFileSync(DB_FILE, 'utf8')),
    write: (data) => fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2)),
    
    // Generic CRUD operations
    getAll: (collection) => db.read()[collection] || [],
    getById: (collection, id) => db.read()[collection].find(item => item._id === id),
    create: (collection, item) => {
        const data = db.read();
        item._id = item._id || `${collection}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        item.createdAt = new Date().toISOString();
        item.updatedAt = new Date().toISOString();
        data[collection].push(item);
        db.write(data);
        return item;
    },
    update: (collection, id, updates) => {
        const data = db.read();
        const index = data[collection].findIndex(item => item._id === id);
        if (index === -1) return null;
        data[collection][index] = { ...data[collection][index], ...updates, updatedAt: new Date().toISOString() };
        db.write(data);
        return data[collection][index];
    },
    delete: (collection, id) => {
        const data = db.read();
        data[collection] = data[collection].filter(item => item._id !== id);
        db.write(data);
        return true;
    },
    find: (collection, query) => {
        let items = db.read()[collection] || [];
        Object.keys(query).forEach(key => {
            items = items.filter(item => item[key] === query[key]);
        });
        return items;
    }
};

// Razorpay
const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_dummy',
    key_secret: process.env.RAZORPAY_KEY_SECRET || 'dummy_secret'
});

// ============================================
// AUTH MIDDLEWARE
// ============================================
const auth = (req, res, next) => {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Access denied' });
    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET || 'default-secret');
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
// AI ENGINE FUNCTIONS (Simplified)
// ============================================
async function generateProductDescription(title, category) {
    // Simple AI simulation without API
    return `Premium quality ${title} in ${category} category. This product offers exceptional value with cutting-edge features designed for modern professionals. Perfect for those seeking innovation and reliability.`;
}

async function generateKeywords(title, category) {
    return [title.toLowerCase(), category, 'premium', 'quality', 'best', 'innovative', 'professional'];
}

async function aiChat(userMessage, conversationHistory) {
    // Simple AI responses
    const responses = [
        "I'd be happy to help you find the perfect product! What category are you interested in?",
        "Based on your preferences, I recommend checking out our top-rated items in that category.",
        "Great question! Our marketplace offers a wide range of products with verified sellers.",
        "I can help you with product recommendations, order tracking, or seller information. What would you like to know?",
        "Our AI-powered system ensures you get the best matches for your needs. Let me assist you further!"
    ];
    return responses[Math.floor(Math.random() * responses.length)];
}

// ============================================
// AUTH ROUTES
// ============================================
app.post('/api/auth/register', async (req, res) => {
    try {
        const { name, email, phone, password, role } = req.body;
        
        const existingUser = db.find('users', { email })[0];
        if (existingUser) {
            return res.status(400).json({ error: 'Email already registered' });
        }
        
        const hash = await bcrypt.hash(password, 10);
        const user = db.create('users', {
            name, email, phone, password: hash,
            role: role || 'user',
            balance: 0,
            totalEarnings: 0,
            totalSpent: 0,
            aiCredits: 100,
            isVerified: false
        });
        
        const token = jwt.sign(
            { id: user._id, role: user.role },
            process.env.JWT_SECRET || 'default-secret',
            { expiresIn: '7d' }
        );
        
        res.json({
            success: true,
            token,
            user: { ...user, password: undefined }
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = db.find('users', { email })[0];
        
        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }
        
        db.update('users', user._id, { lastActive: new Date().toISOString() });
        
        const token = jwt.sign(
            { id: user._id, role: user.role },
            process.env.JWT_SECRET || 'default-secret',
            { expiresIn: '7d' }
        );
        
        res.json({
            success: true,
            token,
            user: { ...user, password: undefined }
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/auth/me', auth, async (req, res) => {
    try {
        const user = db.getById('users', req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ success: true, user: { ...user, password: undefined } });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// PRODUCT ROUTES
// ============================================
app.get('/api/products', async (req, res) => {
    try {
        const { category, search, sort } = req.query;
        let products = db.getAll('products').filter(p => p.status === 'active');
        
        if (category) products = products.filter(p => p.category === category);
        if (search) {
            const s = search.toLowerCase();
            products = products.filter(p => 
                p.title.toLowerCase().includes(s) || 
                p.description.toLowerCase().includes(s)
            );
        }
        
        if (sort === 'price-low') products.sort((a, b) => a.price - b.price);
        if (sort === 'price-high') products.sort((a, b) => b.price - a.price);
        if (sort === 'rating') products.sort((a, b) => b.rating - a.rating);
        if (sort === 'popular') products.sort((a, b) => b.sales - a.sales);
        
        res.json({ success: true, products });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/products/:id', async (req, res) => {
    try {
        const product = db.getById('products', req.params.id);
        if (!product) return res.status(404).json({ error: 'Product not found' });
        res.json({ success: true, product });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/products', auth, sellerOnly, async (req, res) => {
    try {
        const { title, description, price, category, stock } = req.body;
        
        const aiDescription = await generateProductDescription(title, category);
        const aiKeywords = await generateKeywords(title, category);
        
        const product = db.create('products', {
            title,
            description: description || aiDescription,
            price: parseFloat(price),
            category,
            seller: req.user.id,
            stock: parseInt(stock) || 100,
            sales: 0,
            revenue: 0,
            rating: 0,
            reviews: [],
            tags: aiKeywords,
            aiGenerated: true,
            status: 'active'
        });
        
        res.json({ success: true, product });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.put('/api/products/:id', auth, sellerOnly, async (req, res) => {
    try {
        const product = db.getById('products', req.params.id);
        if (!product || product.seller !== req.user.id) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        const updated = db.update('products', req.params.id, req.body);
        res.json({ success: true, product: updated });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.delete('/api/products/:id', auth, sellerOnly, async (req, res) => {
    try {
        const product = db.getById('products', req.params.id);
        if (!product || product.seller !== req.user.id) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        db.delete('products', req.params.id);
        res.json({ success: true });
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
        
        let total = 0;
        const orderProducts = [];
        
        for (const item of products) {
            const product = db.getById('products', item.product);
            if (!product) {
                return res.status(400).json({ error: `Product not found` });
            }
            if (product.stock < item.quantity) {
                return res.status(400).json({ error: `Insufficient stock for ${product.title}` });
            }
            
            total += product.price * item.quantity;
            orderProducts.push({
                product: product._id,
                quantity: item.quantity,
                price: product.price,
                title: product.title
            });
        }
        
        const platformFee = total * 0.10;
        const sellerAmount = total * 0.70;
        const adminAmount = total * 0.20;
        
        // Create Razorpay order (if keys available)
        let razorpayOrder = null;
        if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_ID !== 'rzp_test_dummy') {
            try {
                razorpayOrder = await razorpay.orders.create({
                    amount: Math.round(total * 100),
                    currency: 'INR',
                    receipt: `order_${Date.now()}`
                });
            } catch (e) {
                console.log('Razorpay order creation failed, using demo mode');
            }
        }
        
        const order = db.create('orders', {
            orderNumber: `ORD-${Date.now()}`,
            user: req.user.id,
            products: orderProducts,
            total,
            platformFee,
            sellerAmount,
            adminAmount,
            shippingAddress,
            razorpayOrderId: razorpayOrder?.id || `demo_${Date.now()}`,
            status: 'pending'
        });
        
        res.json({
            success: true,
            order,
            razorpayOrder: razorpayOrder || { id: order.razorpayOrderId, amount: total * 100 }
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/orders/verify', auth, async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        
        // Verify signature (if real Razorpay)
        if (process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_KEY_SECRET !== 'dummy_secret') {
            const body = razorpay_order_id + '|' + razorpay_payment_id;
            const expectedSignature = crypto
                .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
                .update(body)
                .digest('hex');
            
            if (expectedSignature !== razorpay_signature) {
                return res.status(400).json({ error: 'Invalid signature' });
            }
        }
        
        const order = db.getAll('orders').find(o => o.razorpayOrderId === razorpay_order_id);
        if (!order) {
            return res.status(404).json({ error: 'Order not found' });
        }
        
        // Update order status
        db.update('orders', order._id, {
            status: 'paid',
            razorpayPaymentId: razorpay_payment_id || `pay_demo_${Date.now()}`,
            razorpaySignature: razorpay_signature || 'demo_signature'
        });
        
        // Update product sales and seller balance
        for (const item of order.products) {
            const product = db.getById('products', item.product);
            if (product) {
                db.update('products', product._id, {
                    sales: (product.sales || 0) + item.quantity,
                    stock: (product.stock || 0) - item.quantity,
                    revenue: (product.revenue || 0) + (product.price * item.quantity)
                });
                
                // Update seller balance
                const sellerShare = product.price * item.quantity * 0.70;
                const seller = db.getById('users', product.seller);
                if (seller) {
                    db.update('users', seller._id, {
                        balance: (seller.balance || 0) + sellerShare,
                        totalEarnings: (seller.totalEarnings || 0) + sellerShare
                    });
                }
            }
        }
        
        // Update user spending
        const user = db.getById('users', order.user);
        if (user) {
            db.update('users', user._id, {
                totalSpent: (user.totalSpent || 0) + order.total
            });
        }
        
        // Create transaction
        db.create('transactions', {
            type: 'sale',
            user: order.user,
            order: order._id,
            amount: order.total,
            status: 'completed',
            razorpayId: razorpay_payment_id || `pay_demo_${Date.now()}`,
            description: `Order ${order.orderNumber}`
        });
        
        res.json({ success: true, order: db.getById('orders', order._id) });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/orders/my', auth, async (req, res) => {
    try {
        const orders = db.find('orders', { user: req.user.id })
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// AI ROUTES
// ============================================
app.post('/api/ai/chat', auth, async (req, res) => {
    try {
        const { message } = req.body;
        const aiResponse = await aiChat(message, []);
        
        res.json({
            success: true,
            response: aiResponse
        });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/ai/recommendations', auth, async (req, res) => {
    try {
        const products = db.getAll('products')
            .filter(p => p.status === 'active')
            .sort((a, b) => (b.rating || 0) - (a.rating || 0))
            .slice(0, 10);
        
        res.json({ success: true, recommendations: products });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// USER ROUTES
// ============================================
app.get('/api/user/profile', auth, async (req, res) => {
    try {
        const user = db.getById('users', req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ success: true, user: { ...user, password: undefined } });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/user/withdraw', auth, async (req, res) => {
    try {
        const { amount } = req.body;
        const user = db.getById('users', req.user.id);
        
        if (user.balance < amount) {
            return res.status(400).json({ error: 'Insufficient balance' });
        }
        
        if (amount < 100) {
            return res.status(400).json({ error: 'Minimum withdrawal is ₹100' });
        }
        
        db.update('users', user._id, {
            balance: user.balance - amount
        });
        
        db.create('transactions', {
            type: 'withdrawal',
            user: req.user.id,
            amount,
            status: 'pending',
            description: `Withdrawal request`
        });
        
        res.json({ success: true, message: 'Withdrawal request submitted' });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/user/transactions', auth, async (req, res) => {
    try {
        const transactions = db.find('transactions', { user: req.user.id })
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            .slice(0, 50);
        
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
        const users = db.getAll('users');
        const products = db.getAll('products');
        const orders = db.getAll('orders');
        
        const totalRevenue = orders
            .filter(o => o.status === 'paid')
            .reduce((sum, o) => sum + o.total, 0);
        
        res.json({
            success: true,
            stats: {
                totalUsers: users.length,
                totalSellers: users.filter(u => u.role === 'seller').length,
                totalProducts: products.length,
                totalOrders: orders.length,
                totalRevenue,
                todayOrders: orders.filter(o => {
                    const today = new Date();
                    today.setHours(0, 0, 0, 0);
                    return new Date(o.createdAt) >= today;
                }).length
            }
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/admin/users', auth, adminOnly, async (req, res) => {
    try {
        const users = db.getAll('users').map(u => ({ ...u, password: undefined }));
        res.json({ success: true, users });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/admin/orders', auth, adminOnly, async (req, res) => {
    try {
        const orders = db.getAll('orders')
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            .slice(0, 100);
        
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ============================================
// SEED DATA (Demo Products)
// ============================================
app.post('/api/seed', async (req, res) => {
    try {
        const demoProducts = [
            { title: 'The Quantum Leader', description: 'Leading with AI & Purpose', price: 799, category: 'business', stock: 100 },
            { title: 'Mindful Innovation', description: 'Consciousness Drives Creativity', price: 599, category: 'self-help', stock: 100 },
            { title: 'The AI Revolution', description: 'Human-Machine Collaboration', price: 999, category: 'technology', stock: 100 },
            { title: 'Healing Horizons', description: 'Integrative Medicine', price: 699, category: 'health', stock: 100 }
        ];
        
        demoProducts.forEach(p => {
            db.create('products', {
                ...p,
                seller: 'demo_seller',
                sales: Math.floor(Math.random() * 50),
                revenue: Math.floor(Math.random() * 30000),
                rating: 4.5 + Math.random() * 0.5,
                reviews: [],
                tags: [p.category, 'premium'],
                aiGenerated: true,
                status: 'active'
            });
        });
        
        res.json({ success: true, message: 'Demo data seeded' });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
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

app.get('/health', (req, res) => {
    res.json({
        status: 'OK',
        timestamp: new Date().toISOString(),
        version: '2.0.0',
        database: 'JSON File (No MongoDB)',
        ai: 'Active',
        payments: 'Razorpay Ready'
    });
});

// ============================================
// START SERVER (NO MONGODB!)
// ============================================
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log('🚀 ========================================');
    console.log('✅ AURELIA AI Marketplace Running');
    console.log(`🌐 URL: http://localhost:${PORT}`);
    console.log('📦 Database: JSON File (No MongoDB needed!)');
    console.log('🤖 AI Engine: Active');
    console.log('💰 Razorpay: Ready');
    console.log('🚀 ========================================');
});

module.exports = app;
