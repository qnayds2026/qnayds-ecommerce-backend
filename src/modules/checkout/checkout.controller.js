const checkoutService = require("./checkout.service");

const checkout = async (req, res, next) => {
  try {
    const body = req.validated?.body ?? req.body;
    const data = await checkoutService.checkout(
      req.user,
      body,
      req.get("Idempotency-Key")
    );
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const quote = async (req, res, next) => {
  try {
    const body = req.validated?.body ?? req.body;
    const data = await checkoutService.quote(req.user, body);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

module.exports = { checkout, quote };