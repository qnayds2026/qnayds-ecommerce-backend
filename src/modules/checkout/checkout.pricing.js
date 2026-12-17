const { Prisma } = require("@prisma/client");
const { getShippingCharge } = require("../reseller/reseller.service");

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

  const marginTotal = margin.mul(totalQuantity);
  const shippingCharge = getShippingCharge();

  return {
    margin,
    maxMargin: null,
    marginTotal,
    shippingCharge,
    subtotal,
    customerTotal: subtotal.add(shippingCharge).add(marginTotal),
  };
}

module.exports = { priceReselling };