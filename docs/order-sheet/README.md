# Order sheet connection

`Code.gs` is a Google Apps Script that keeps the ORDER tab and QCart in step every 15 minutes. It needs no Google Cloud key.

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
