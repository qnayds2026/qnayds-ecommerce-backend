const asyncHandler = require("../../utils/asyncHandler");
const invoiceService = require("./invoices.service");

const getCustomerInvoice = asyncHandler(async (req, res) => {
  const data = await invoiceService.getCustomerInvoice(
    req.user,
    req.validated.params.orderId
  );

  res.json({
    success: true,
    message: "Invoice fetched successfully",
    data,
  });
});

module.exports = { getCustomerInvoice };