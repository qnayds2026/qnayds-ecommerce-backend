
const bankService = require("./reseller.bank.service");

function createBankAccount(req, res, next) {
  bankService
    .createBankAccount(req.user, req.validated.body)
    .then((data) => res.status(201).json({ success: true, data }))
    .catch((err) => {
      console.error("CREATE BANK ACCOUNT ERROR:", err);
      next(err);
    });
}

function listBankAccounts(req, res, next) {
  bankService
    .listBankAccounts(req.user)
    .then((data) => res.json({ success: true, data }))
    .catch(next);
}

function getBankAccount(req, res, next) {
  bankService
    .getBankAccount(req.user, req.validated.params.id)
    .then((data) => res.json({ success: true, data }))
    .catch(next);
}

function updateBankAccount(req, res, next) {
  bankService
    .updateBankAccount(
      req.user,
      req.validated.params.id,
      req.validated.body
    )
    .then((data) => res.json({ success: true, data }))
    .catch(next);
}

function setPrimaryBankAccount(req, res, next) {
  bankService
    .setPrimaryBankAccount(req.user, req.validated.params.id)
    .then((data) => res.json({ success: true, data }))
    .catch(next);
}

function deleteBankAccount(req, res, next) {
  bankService
    .deleteBankAccount(req.user, req.validated.params.id)
    .then((data) => res.json({ success: true, data }))
    .catch(next);
}

module.exports = {
  createBankAccount,
  listBankAccounts,
  getBankAccount,
  updateBankAccount,
  setPrimaryBankAccount,
  deleteBankAccount,
};
