const { Prisma } = require("@prisma/client");
const ApiError = require("../../utils/ApiError");
const {
  getShippingCharge,
  getMaxMarginPercent,
} = require("../reseller/reseller.service");

const D = Prisma.Decimal;

// items: [{ unitPrice: Decimal, quantity: number }]
// marginInput: margin per unit (string)
function priceReselling(items, marginInput = "0") {
  const margin = new D(marginInput);

  const subtotal = items.reduce(
    (sum, i) => sum.add(new D(i.unitPrice).mul(i.quantity)),
    new D(0)
  );
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);

  // Ettavum vila kuranja item-inte limit.
  const maxMargin = items
    .map((i) =>
      new D(i.unitPrice).mul(getMaxMarginPercent()).div(100).toDecimalPlaces(2, D.ROUND_DOWN)
    )
    .reduce((min, v) => (v.lt(min) ? v : min));

  if (margin.gt(maxMargin)) {
    throw ApiError.badRequest(
      `Margin cannot be more than ${maxMargin.toFixed(2)} per unit`
    );
  }

  const marginTotal = margin.mul(totalQuantity);
  const shippingCharge = getShippingCharge();

  return {
    margin,
    maxMargin,
    marginTotal,
    shippingCharge,
    subtotal,
    customerTotal: subtotal.add(shippingCharge).add(marginTotal),
  };
}

module.exports = { priceReselling };