const express = require('express');
const morgan = require('morgan');
const colors = require('colors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const bcrypt = require('bcrypt');

const app = express();
const PORT = 3000;
const db = require('./db'); // Import the database connection

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(morgan('dev'));

app.set('view engine', 'ejs');
app.set('views', __dirname + '/views');
app.use(express.static('public'));

// Session setup
app.use(session({
    secret: 'your-secret-key',
    resave: false,
    saveUninitialized: false
}));

app.use((req, res, next) => {
    res.locals.user = req.session.user;
    next();
});

// ==========================
// Ensure User is Logged In
// ==========================
function ensureLoggedIn(req, res, next) {
    if (!req.session.user) {
        return res.redirect('/login');
    }
    next();
}

// ==========================
// SIGNUP FORM
// ==========================
app.get('/signup', (req, res) => {
    res.render('auth/signup', { error: null });
});

app.post('/signup', async (req, res) => {
    const { full_name, username, password, room_num, email } = req.body;

    try {
        const hashedPassword = await bcrypt.hash(password, 10);

        await db.query(
            `INSERT INTO users (full_name, username, password, room_num, email)
             VALUES (?, ?, ?, ?, ?)`,
            [full_name, username, hashedPassword, room_num, email]
        );

        const [[user]] = await db.query(
            'SELECT * FROM users WHERE username = ?',
            [username]
        );

        req.session.user = {
            user_id: user.user_id,
            username: user.username,
            full_name: user.full_name,
            room_num: user.room_num,
            email: user.email
        };

        res.redirect('/index');
    } catch (err) {
        console.error("Signup error:", err);
        let errorMsg = 'Signup failed. Please try again.';
        if (err.code === 'ER_DUP_ENTRY') {
            errorMsg = 'Username or email already taken.';
        }
        res.render('auth/signup', { error: errorMsg });
    }
});

// ==========================
// LOGIN ROUTES
// ==========================
app.get('/login', (req, res) => {
    res.render('auth/login', { error: null });
});

app.post('/login', async (req, res) => {
    const { username, password } = req.body;

    try {
        const [[user]] = await db.query(
            'SELECT * FROM users WHERE username = ? LIMIT 1',
            [username]
        );

        if (!user) {
            return res.render('auth/login', { error: 'Invalid username or password.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.render('auth/login', { error: 'Invalid username or password.' });
        }

        req.session.user = {
            user_id: user.user_id,
            username: user.username,
            full_name: user.full_name,
            room_num: user.room_num,
            email: user.email
        };

        res.redirect('/index');
    } catch (err) {
        console.error("Login error:", err);
        res.render('auth/login', { error: 'Login failed. Please try again.' });
    }
});

// ==========================
// INDEX ROUTE (Dashboard)
// ==========================
app.get('/index', ensureLoggedIn, async (req, res) => {
    try {
        const [countResult] = await db.query(`SELECT COUNT(*) as count FROM items`);
        const stats = [{ status: 'Total Items', count: countResult[0].count }];

        res.render('index', {
            message: `Welcome, ${req.session.user.full_name}!`,
            stats
        });
    } catch (err) {
        console.error("Error loading index:", err);
        res.render('index', {
            message: 'Dashboard error',
            stats: [],
            error: 'Could not load item stats.'
        });
    }
});

// ==========================
// LOGOUT
// ==========================
app.get('/logout', (req, res) => {
    req.session.destroy(err => {
        if (err) console.error(err);
        res.redirect('/login');
    });
});

// ==========================
// File Upload Setup (Multer)
// ==========================
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'public/uploads/');
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});
const upload = multer({ storage });

// Home route
app.get('/', ensureLoggedIn, async (req, res) => {
    try {
        const [counts] = await db.query(`
            SELECT 
                statuses.label AS status,
                COUNT(*) AS count
            FROM items
            JOIN statuses ON items.status_id = statuses.status_id
            GROUP BY statuses.label
        `);
        res.render('index', {
            message: "Welcome to the Lost and Found System",
            stats: counts
        });
    } catch (err) {
        console.error("Error loading dashboard:", err);
        res.status(500).render('index', {
            message: "Welcome to the Lost and Found System",
            stats: [],
            error: err.message
        });
    }
});

// List all items
app.get('/itemlist', ensureLoggedIn, async (req, res) => {
    const { classification_id, status } = req.query;

    try {
        const [classifications] = await db.query(`SELECT * FROM classifications`);

        let itemsQuery = `
            SELECT items.*, 
                   statuses.label AS status_label, 
                   classifications.name AS classification_name,
                   users.full_name, users.room_num, users.email
            FROM items 
            JOIN statuses ON items.status_id = statuses.status_id
            JOIN classifications ON items.classification_id = classifications.classification_id
            JOIN users ON items.user_id = users.user_id
            WHERE 1 = 1
        `;

        const queryParams = [];

        if (classification_id) {
            itemsQuery += ` AND items.classification_id = ?`;
            queryParams.push(classification_id);
        }
        if(status) {
            itemsQuery += ' AND statuses.label = ?';
            queryParams.push(status);
        }
        itemsQuery += ` ORDER BY items.date_reported DESC`;

        const [items] = await db.query(itemsQuery, queryParams);

         res.render('itemlist', {
            items,
            classifications,
            selected: classification_id || "",
            status: status || "",   
            error: null
        });
        
    } catch (err) {
        console.error("Error fetching items:", err);
        res.status(500).render('itemlist', {
            items: [],
            classifications: [],
            selected: "",
            status: "",
            error: err.message
        });
    }
});

// Show Add Item Form
app.get('/itemadd', ensureLoggedIn, async (req, res) => {
    try {
        const [statuses] = await db.query('SELECT * FROM statuses');
        const [classifications] = await db.query('SELECT * FROM classifications');

        res.render('itemadd', {
            statuses,
            classifications,
            user: req.session.user,
            error: null
        });
    } catch (err) {
        console.error("Error loading item add form:", err);
        res.status(500).send("Server Error");
    }
});

// Add item (POST)
app.post('/itemadd', ensureLoggedIn, upload.single('picture'), async (req, res) => {
    const { name, location, date_reported, classification_id } = req.body;
    const status_id = 1;
    const picture = req.file ? req.file.filename : null;
    const user = req.session.user;
    const user_id = user.user_id;

    try {
        const [itemResult] = await db.query(
            `INSERT INTO items (user_id, name, picture, location, date_reported, status_id, classification_id) 
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [user_id, name, picture, location, date_reported, status_id, classification_id]
        );

        await db.query(
            `INSERT INTO reports (item_id, status_id, picture, updated_by) 
             VALUES (?, ?, ?, ?)`,
            [itemResult.insertId, status_id, picture, user_id]
        );

        res.redirect('/itemlist');
    } catch (err) {
        console.error("Error adding item:", err);

        const [statuses] = await db.query('SELECT * FROM statuses');
        const [classifications] = await db.query('SELECT * FROM classifications');

        res.render('itemadd', {
            error: 'Failed to add item. Please try again.',
            statuses,
            classifications,
            user
        });
    }
});

// Update item select page
app.get('/itemupdate', ensureLoggedIn, async (req, res) => {
    try {
        const [items] = await db.query(`
            SELECT items.item_id, items.name, users.full_name
            FROM items 
            JOIN users ON items.user_id = users.user_id
            ORDER BY items.date_reported DESC
        `);
        res.render('itemupdate', { items, error: null });
    } catch (err) {
        console.error("Error loading item selection:", err);
        res.render('itemupdate', { items: [], error: err.message });
    }
});

// POST: Redirect to item update form
app.post('/item/update/redirect', (req, res) => {
    const { item_id } = req.body;
    res.redirect(`/item/${item_id}/update`);
});

// GET: Render update form for specific item
app.get('/item/:id/update', ensureLoggedIn, async (req, res) => {
    const item_id = req.params.id;

    try {
        const [[item]] = await db.query(`
            SELECT items.*, statuses.label AS status_label, users.full_name 
            FROM items 
            JOIN statuses ON items.status_id = statuses.status_id
            JOIN users ON items.user_id = users.user_id
            WHERE items.item_id = ?
        `, [item_id]);

        const [statuses] = await db.query(`SELECT * FROM statuses`);

        if (!item) {
            return res.status(404).render('errors/itemerror', {
                error: "Item not found or may have been removed."
            });
        }

        res.render('itemupdateform', { item, statuses, error: null });
    } catch (err) {
        console.error("Error loading item update form:", err);
        res.status(500).render('errors/itemerror', { error: err.message });
    }
});

// POST: Update item
app.post('/item/:id/update', ensureLoggedIn, async (req, res) => {
    const item_id = req.params.id;
    const { status_id } = req.body;

    try {
        const [[item]] = await db.query(`SELECT * FROM items WHERE item_id = ?`, [item_id]);

        if (!item) {
            return res.status(404).render('errors/itemerror', {
                error: "Item not found or may have been removed."
            });
        }

        await db.query(`UPDATE items SET status_id = ? WHERE item_id = ?`, [status_id, item_id]);

        await db.query(
            `INSERT INTO reports (item_id, status_id, picture, updated_by) VALUES (?, ?, ?, ?)`,
            [item_id, status_id, item.picture, item.user_id]
        );

        res.redirect('/itemlist');
    } catch (err) {
        console.error("Error updating item:", err);
        res.status(500).render('errors/itemerror', { error: err.message });
    }
});

// 404 fallback
app.use((req, res) => {
    res.status(404).render('errors/itemerror', {
        error: "Page not found."
    });
});

// General error handler
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: err.message, stack: err.stack });
});

// Start server
app.listen(PORT, () => {
    console.log(`📚 Student website is running at http://localhost:${PORT}`.rainbow);
});
