const express = require('express');
const router = express.Router();
const { api } = require('../api');
const authHelper = require('../helpers/authentication');
const { createErrorNotification } = require('../helpers/errorHandler');

// secure routes
router.use(authHelper.authChecker);

router.post('/', async function (req, res) {
    try {
        const { firstName, lastName, email, password, password_new } = req.body;
        await api(req, { json: true, version: 'v3' })
            .patch('/account/me', {
                json: {
                    passwordOld: password,
                    passwordNew: password_new !== '' ? password_new : undefined,
                    firstName,
                    lastName,
                    email,
                }
            });
        authHelper.populateCurrentUser.bind(this, req, res);
        res.redirect('/account/');
    } catch (err) {
        res.render('account/settings', {
            title: 'Dein Account',
            notification: createErrorNotification(err, req, res),
        });
    }
});

router.get('/', function (req, res) {
    res.render('account/settings', {
        title: 'Dein Account',
        userId: res.locals.currentUser._id
    });
});

router.get('/user', function (req, res) {
    res.locals.currentUser.schoolName = res.locals.currentSchoolData.name;
    res.json(res.locals.currentUser);
});

module.exports = router;
