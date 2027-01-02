/**
 * Keeps the team's ORDER tab and QCart in step, every 15 minutes and when QCart confirms an order:
 *   - each order confirmed in QCart becomes a new row below the last order
 *   - tracking ID, dispatch date and delivery status are filled in from QCart
 *   - a delivery status changed in the sheet is sent to QCart
 * Run setup once. See README.md beside this file.
 *
 * Keep this as its own project at script.google.com, not inside the sheet: everyone who can edit
 * the sheet could otherwise open it and read the secret.
 */
var SHEET_ID = '1SDX2ECUywivMG7XYP694pEqBbajlJc8bm2OnkfGzG2I';
var TAB_NAME = 'ORDER';
var EVERY_MINUTES = 15;

var HEADINGS = {
  serial: 'SL.NO',
  product: 'PRODUCT NAME',
  quantity: 'QTY',
  price: 'RESELLER PRICE',
  margin: 'RESELLERS PROFIT',
  customer: 'CUSTOMER NAME',
  address: 'ADDRESS FORM',
  phone: 'PHONE NUMBER',
  tracking: 'TRACKING ID',
  dispatched: 'DISPATCHED DATE',
  status: 'DELIVERY STATUS',
  reseller: 'RESELLER NAME',
  prepaid: 'COD CREDITTED FROM POST OFFICE'
};
var RANK = {
  '': 0, 'ON THE WAY': 1, 'READY TO DELIVER': 2, 'OUT FOR DELIVERY': 3, 'KEPT ON HOLD': 3,
  'DELIVERED': 4, 'RETURNED': 5, 'CANCELLED': 5
};
var FINAL = ['DELIVERED', 'RETURNED'];
var BATCH = 100;

/** Run this once by hand. It connects the orders already in the sheet, then starts the schedule. */
function setup() {
  var qcartRows = callQcart_('get', '/rows');
  withLock_(function () {
    var table = readTable_();
    var saved = PropertiesService.getScriptProperties();
    var linked = 0;
    qcartRows.forEach(function (order) {
      if (saved.getProperty('row:' + order.id)) return;
      var matches = unlinkedRows_(table, saved.getProperties(), order);
      if (matches.length > 1) {
        throw new Error('Rows ' + matches.map(function (m) { return m.number; }).join(' and ') +
          ' both look like the same QCart order. Correct the sheet, then run setup again.');
      }
      if (matches.length === 1) {
        saved.setProperty('row:' + order.id, String(matches[0].serial));
        linked += 1;
      }
    });
    console.log(linked + ' orders already in the sheet were connected.');
  });

  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(EVERY_MINUTES).create();
  sync();
}

function sync() {
  var qcartRows = callQcart_('get', '/rows');
  withLock_(function () {
    var updates = updateSheet_(qcartRows);
    sendStatuses_(updates);
  });
}

/**
 * QCart calls this when an order is confirmed, so the row is there within seconds. It only writes to
 * the sheet. Statuses are left to sync: DELIVERED and RETURNED need two scheduled runs to be sent.
 */
function doPost(e) {
  if (!isFromQcart_(e)) return answer_({ ok: false, error: 'not allowed' });
  try {
    // Inside the lock, so a push that waited for another run still reads the newest orders.
    withLock_(function () {
      updateSheet_(callQcart_('get', '/rows'));
    });
    return answer_({ ok: true });
  } catch (error) {
    console.error('Push failed, the next scheduled run will add the order: ' + error.message);
    return answer_({ ok: false, error: 'failed, see the script executions' });
  }
}

/** The web app is open to anyone, so nothing runs without the secret. */
function isFromQcart_(e) {
  var secret = String(PropertiesService.getScriptProperties().getProperty('ORDER_PUSH_SECRET') || '').trim();
  if (secret.length < 32) {
    console.warn('Add ORDER_PUSH_SECRET, at least 32 characters, in Project Settings > Script Properties');
    return false;
  }
  try {
    return JSON.parse(e.postData.contents).secret === secret;
  } catch (error) {
    return false;
  }
}

function answer_(result) {
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

/** Writes QCart's news to the sheet, and returns the rows where the sheet is further along. */
function updateSheet_(qcartRows) {
  var table = readTable_();
  var saved = PropertiesService.getScriptProperties();
  var links = saved.getProperties();
  var ahead = [];

  qcartRows.forEach(function (order) {
    var serial = links['row:' + order.id];

    if (!serial) {
      if (!order.canAdd) return;
      // The hourly check or the team may have entered this order already. A row that has been sent
      // further than QCart knows is an older order of the same customer.
      var entered = unlinkedRows_(table, links, order).filter(function (r) {
        return RANK[upper_(r.status)] === RANK[order.status];
      })[0];
      if (entered) {
        links['row:' + order.id] = String(entered.serial);
        saved.setProperty('row:' + order.id, String(entered.serial));
        return;
      }
      // The shop.qnayds.in system and the team add rows to this tab too.
      var next = table.lastRow + 1;
      if (next <= table.tab.getMaxRows() &&
          String(table.tab.getRange(next, table.column.customer + 1).getValue()).trim() !== '') {
        throw new Error('Row ' + next + ' was just filled by someone else. Trying again on the next run.');
      }
      table.lastRow = next;
      table.lastSerial += 1;
      // Saved before writing: if the run stops half way, a missing row is better than a parcel sent twice.
      saved.setProperty('row:' + order.id, String(table.lastSerial));
      addRow_(table, order);
      return;
    }

    var row = table.rows.filter(function (r) {
      return String(r.serial) === serial && samePhone_(r.phone, order.phone);
    })[0];
    if (!row) {
      console.warn('SL.NO ' + serial + ' was removed or changed, so it is not being updated.');
      return;
    }

    // The team also fills these cells, so only gaps are filled and a status never moves back.
    if (!String(row.tracking).trim() && order.tracking) write_(table, row.number, 'tracking', order.tracking);
    if (!String(row.dispatched).trim() && order.shippedAt) writeDate_(table, row.number, order.shippedAt);

    var inSheet = upper_(row.status);
    var sheetRank = RANK[inSheet];
    if (sheetRank === undefined) return;
    if (RANK[order.status] > sheetRank) {
      write_(table, row.number, 'status', order.status);
    } else if (sheetRank > RANK[order.status]) {
      ahead.push({ id: order.id, phone: String(row.phone), status: inSheet, tracking: String(row.tracking).trim(), serial: serial });
    }
  });
  return ahead;
}

/** Rows with this order's phone number, product and COD value that no other QCart order uses. */
function unlinkedRows_(table, links, order) {
  var used = Object.keys(links).filter(function (key) { return key.indexOf('row:') === 0; })
    .map(function (key) { return links[key]; });
  return table.rows.filter(function (row) {
    return samePhone_(row.phone, order.phone) && upper_(row.product) === order.product &&
      Number(row.cod) === order.cod && String(row.serial).trim() !== '' && used.indexOf(String(row.serial)) < 0;
  });
}

function sendStatuses_(ahead) {
  var saved = PropertiesService.getScriptProperties();
  var before = JSON.parse(saved.getProperty('waiting') || '{}');
  var waiting = {};

  // DELIVERED and RETURNED can't be undone in QCart. They are sent only if they are still there
  // on the next run, which leaves time to correct a wrong click.
  var ready = ahead.filter(function (update) {
    if (FINAL.indexOf(update.status) < 0) return true;
    waiting[update.id] = update.status;
    return before[update.id] === update.status;
  });
  saved.setProperty('waiting', JSON.stringify(waiting));
  if (ready.length === 0) return;

  if (anyoneCanEdit_()) {
    console.warn('Statuses were not sent to QCart: anyone with the link can edit the sheet. ' +
      'Change General access to Viewer or Restricted.');
    return;
  }

  for (var i = 0; i < ready.length; i += BATCH) {
    var batch = ready.slice(i, i + BATCH);
    var results = callQcart_('post', '/statuses', {
      updates: batch.map(function (u) {
        return { id: u.id, phone: u.phone, status: u.status, tracking: u.tracking };
      })
    });
    results.forEach(function (r, n) {
      if (r.result !== 'updated' && r.result !== 'unchanged') {
        console.warn('SL.NO ' + batch[n].serial + ': ' + r.result);
      }
    });
  }
}

/** If the sharing can't be read, the sheet is treated as open. */
function anyoneCanEdit_() {
  try {
    var file = DriveApp.getFileById(SHEET_ID);
    var access = file.getSharingAccess();
    var open = access === DriveApp.Access.ANYONE || access === DriveApp.Access.ANYONE_WITH_LINK;
    return open && file.getSharingPermission() === DriveApp.Permission.EDIT;
  } catch (error) {
    console.warn('The sheet sharing could not be checked: ' + error.message);
    return true;
  }
}

function readTable_() {
  var tab = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB_NAME);
  if (!tab) throw new Error('There is no tab named ' + TAB_NAME);
  var values = tab.getDataRange().getValues();
  var headings = values[0].map(function (h) { return upper_(h).replace(/\s+/g, ' '); });

  var column = {};
  Object.keys(HEADINGS).forEach(function (key) {
    column[key] = headings.indexOf(HEADINGS[key]);
    if (column[key] < 0) throw new Error('The heading ' + HEADINGS[key] + ' is missing');
  });
  // The COD value column has no heading. It follows RESELLERS PROFIT.
  column.cod = column.margin + 1;
  if (headings[column.cod] !== '' && headings[column.cod].indexOf('COD') !== 0) {
    throw new Error('The COD value column after RESELLERS PROFIT was moved');
  }

  var keys = Object.keys(column);
  var table = { tab: tab, column: column, rows: [], lastRow: 1, lastSerial: 0 };
  for (var i = 1; i < values.length; i += 1) {
    var row = { number: i + 1 };
    var used = false;
    keys.forEach(function (key) {
      row[key] = values[i][column[key]];
      if (String(row[key]).trim() !== '') used = true;
    });
    // The expense list beside the orders has its own length, so it is not counted here.
    if (!used) continue;
    table.rows.push(row);
    table.lastRow = row.number;
    if (Number(row.serial) > table.lastSerial) table.lastSerial = Number(row.serial);
  }
  return table;
}

function addRow_(table, order) {
  var n = table.lastRow;
  if (n > table.tab.getMaxRows()) table.tab.insertRowsAfter(table.tab.getMaxRows(), 1);
  write_(table, n, 'serial', table.lastSerial);
  ['product', 'quantity', 'price', 'margin', 'cod', 'customer', 'address', 'phone', 'reseller', 'prepaid', 'tracking', 'status']
    .forEach(function (key) { write_(table, n, key, order[key]); });
  if (order.shippedAt) writeDate_(table, n, order.shippedAt);
}

function write_(table, rowNumber, key, value) {
  if (value === '' || value === null || value === undefined) return;
  // Customer text must never run as a formula.
  if (typeof value === 'string') value = value.replace(/^[\s=+\-@']+/, '');

  var cell = table.tab.getRange(rowNumber, table.column[key] + 1);
  var rule = cell.getDataValidation();
  // A dropdown refuses a name that is not in its list. Allow it in this cell, with a warning mark.
  if (rule && !rule.getAllowInvalid()) cell.setDataValidation(rule.copy().setAllowInvalid(true).build());
  cell.setValue(value);
}

function writeDate_(table, rowNumber, iso) {
  var day = Utilities.formatDate(new Date(iso), 'Asia/Kolkata', 'yyyy-MM-dd').split('-').map(Number);
  table.tab.getRange(rowNumber, table.column.dispatched + 1)
    .setValue(new Date(day[0], day[1] - 1, day[2]))
    .setNumberFormat('d/m/yyyy');
}

function callQcart_(method, path, body) {
  var settings = PropertiesService.getScriptProperties();
  var url = settings.getProperty('QCART_API_URL');
  var secret = settings.getProperty('ORDER_SHEET_SECRET');
  if (!url || !secret) throw new Error('Add QCART_API_URL and ORDER_SHEET_SECRET in Project Settings > Script Properties');

  var options = { method: method, headers: { Authorization: 'Bearer ' + secret }, muteHttpExceptions: true };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  var response = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/api/v1/order-sheet' + path, options);
  if (response.getResponseCode() !== 200) {
    throw new Error('QCart answered ' + response.getResponseCode() + ' for ' + path);
  }
  return JSON.parse(response.getContentText()).data;
}

function withLock_(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Another run is still working');
  try {
    work();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function upper_(text) {
  return String(text === null || text === undefined ? '' : text).trim().toUpperCase();
}

function samePhone_(a, b) {
  var digits = function (phone) { return String(phone).replace(/\D/g, '').slice(-10); };
  return digits(a) !== '' && digits(a) === digits(b);
}
