# Order sheet connection

`Code.gs` is a Google Apps Script that keeps the ORDER tab and QCart in step every 15 minutes. It needs no Google Cloud key. With the optional push below, a confirmed order is in the sheet within seconds.

| DELIVERY STATUS in the sheet | Shipment in QCart |
| --- | --- |
| ON THE WAY | SHIPPED |
| READY TO DELIVER (not in the dropdown yet) | IN_TRANSIT |
| OUT FOR DELIVERY | OUT_FOR_DELIVERY |
| DELIVERED | DELIVERED, and the stock is deducted |
| RETURNED | RETURN_TO_ORIGIN |
| KEPT ON HOLD | no change |

- **When they differ,** the status that is further along wins. Nothing moves back.
- **DELIVERED and RETURNED are final in QCart,** so they are sent only if they are still in the sheet on the next run.
- **An order with no shipment in QCart** gets one from the sheet's TRACKING ID, with India Post as the courier. Without a tracking ID, nothing is sent.
- **Statuses are not sent while anyone with the link can edit the sheet.**
- Only QCart orders are connected. Rows the team typed are never read into QCart or changed.

## Turning it on

Do these after this code is deployed.

1. Set the sheet's General access to Viewer or Restricted. Keep only admins as Editors, including the account that will run the script.
2. Claude's hourly check can keep running as a backup. Each one recognises rows the other added. Stop anything else that adds orders.
3. In Railway, set `ORDER_SHEET_SECRET` to a random text of at least 32 characters.
4. At script.google.com, create a new project and replace its code with `Code.gs`.
5. In Project Settings > Script Properties, add `QCART_API_URL` (the backend address, without `/api/v1`) and `ORDER_SHEET_SECRET` (the same value).
6. Choose `setup`, click Run, and allow access.

`setup` connects the QCart orders that are already in the sheet, by phone number, product and COD value, so they are not added again. To stop the connection, delete the trigger in the script's Triggers page.

## Adding confirmed orders within seconds

When an order is confirmed, the backend calls the script's web app (`doPost`), which reads QCart and updates the rows. It never sends statuses to QCart: that stays with the 15-minute run, because DELIVERED and RETURNED must be seen by two scheduled runs. If a push fails, the next scheduled run adds the order.

Do these after this code is deployed.

1. Replace the script's code with `Code.gs` and save. Don't run `setup` again. The trigger and the connected rows stay as they are.
2. In Project Settings > Script Properties, add `ORDER_PUSH_SECRET`: a new random text of at least 32 characters, not the same as `ORDER_SHEET_SECRET`.
3. Choose Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the address that ends in `/exec`.
4. In Railway, set `ORDER_PUSH_SECRET` (the same value) and `ORDER_SHEET_PUSH_URL` (the address).

The address is public, so the secret is what protects it. After a later change to `Code.gs`, use Deploy > Manage deployments > Edit > New version, which keeps the address. To stop the push, remove `ORDER_SHEET_PUSH_URL` in Railway.
