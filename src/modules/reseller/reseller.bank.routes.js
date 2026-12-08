

const router = require("express").Router();

const authenticate = require("../../middilewares/authenticate");
const authorize = require("../../middilewares/authorize");
const validate = require("../../middilewares/validateRequest");

const controller = require("./reseller.bank.controller");
const validation = require("./reseller.bank.validation");

router.use(authenticate);
router.use(authorize("CUSTOMER", "RESELLER"));

router.post(
  "/bank-accounts",
  validate({ body: validation.createBankAccountBody }),
  controller.createBankAccount
);

router.get(
  "/bank-accounts",
  controller.listBankAccounts
);

router.get(
  "/bank-accounts/:id",
  validate({ params: validation.bankAccountIdParam }),
  controller.getBankAccount
);

router.patch(
  "/bank-accounts/:id",
  validate({
    params: validation.bankAccountIdParam,
    body: validation.updateBankAccountBody,
  }),
  controller.updateBankAccount
);

router.patch(
  "/bank-accounts/:id/primary",
  validate({ params: validation.bankAccountIdParam }),
  controller.setPrimaryBankAccount
);

router.delete(
  "/bank-accounts/:id",
  validate({ params: validation.bankAccountIdParam }),
  controller.deleteBankAccount
);

module.exports = router;
