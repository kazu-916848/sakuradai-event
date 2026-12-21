/**
 * 桜台自治会 イベント申込システム 第11版（キャンセル待ち＋部ごとの担当＋名簿＋申込の変更・追加分のキャンセル待ち）
 * ------------------------------------------------------------
 * Googleスプレッドシートに紐づけて使う Google Apps Script です。
 * 自治会館の予約システムとは別のスプレッドシート・別のミニアプリとして動きます。
 *
 * 【スクリプト プロパティ】（Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」）
 *   LINE_CHANNEL_ID      : イベント申込用 LINEミニアプリ チャネルのチャネルID
 *                          （開発用・審査用・本番用で違う場合はカンマ区切りで複数指定）
 *   LINE_MESSAGING_TOKEN : 自治会公式LINE（Messaging API チャネル）の
 *                          チャネルアクセストークン（長期）。予約システムと同じものでよい
 *
 * 【申込の考え方】
 *   1件の申込 ＝ 同じ世帯の参加者のまとまり。
 *   代表者の氏名・住所・電話番号と、参加者全員の氏名・区分（大人／中学生／小学生／未就学児）を受け付けます。
 *   定員は参加者の人数で判定します。
 *
 * 【キャンセル待ち】
 *   定員を超える申込は、本人の了承を得て「キャンセル待ち」として受け付けます（組ごと）。
 *   取り消しが出たときや定員を増やしたときに、申し込んだ順に繰り上げます。
 *   先頭の組が入りきらないときは、後ろの組を先に入れずに待ちます（順番を守るため）。
 *   キャンセル待ちの人がいる間は、新しい申込もキャンセル待ちの列の後ろに並びます。
 *
 * 【部ごとの担当】
 *   イベントには「担当部」を付けます。担当者は「部」シートの部ごとの合言葉で登録し、
 *   自分の部のイベントだけを扱えます（他の部のイベントは見えません）。
 *   「部」シートで管理者＝はい の部（総務部）の担当者は、すべての部のイベントを扱えます。
 */

const TZ = 'Asia/Tokyo';
const SH = { EVENT: 'イベント', APP: '申込', PERSON: '参加者', STAFF: '担当者', DEPT: '部', CONF: '設定', QUESTION: '質問' };

// 「イベント」シートの列（0始まり）
// 「住所の入力」「電話番号の入力」は、申込のときに必須にするか（必須／任意。空欄は必須）
const EVENT_HEADERS = ['イベントID', 'イベント名', '開催日', '時間', '場所', '内容', '申込締切', '定員', '状態', '登録日時', '担当部',
  '住所の入力', '電話番号の入力'];
const EV = { ID: 0, NAME: 1, DATE: 2, TIME: 3, PLACE: 4, DETAIL: 5, DEADLINE: 6, CAP: 7, STATUS: 8, CREATED: 9, DEPT: 10,
  ADDR_REQ: 11, PHONE_REQ: 12 };
const REQ_VALUES = ['必須', '任意'];

// 「申込」シートの列（1行＝1件の申込）
// 「元の申込ID」は、申込の変更で追加した人だけをキャンセル待ちにした「追加分」の申込に入る
const APP_HEADERS = ['申込ID', '受付日時', 'イベントID', 'イベント名', '代表者氏名', '住所', '電話番号',
  '人数', '大人', '子ども', '備考', '状態', 'LINEユーザーID', '処理日時', '元の申込ID', '中学生', '小学生', '未就学児',
  '受付経路', '入力した担当者', '回答', '回答データ'];
// 「子ども」列は中学生・小学生・未就学児の合計。内訳は右端の3列
const AP = { ID: 0, CREATED: 1, EVENT: 2, EVNAME: 3, NAME: 4, ADDRESS: 5, PHONE: 6,
  COUNT: 7, ADULT: 8, CHILD: 9, NOTE: 10, STATUS: 11, USER: 12, UPDATED: 13, PARENT: 14,
  JHS: 15, ES: 16, PRE: 17, ROUTE: 18, ENTERED_BY: 19, ANSWERS_TEXT: 20, ANSWERS: 21 };
// 受付経路。LINE以外は担当者が代わりに登録する（代理申込。本人にLINEで知らせられない）
const ROUTE_LINE = 'LINE';
const PROXY_ROUTES = ['紙', '電話', '窓口'];

// 「参加者」シートの列（1行＝1人）
// 「回答」は人が読む形（例：アレルギー：卵）、「回答データ」はプログラムが読む形（変更しないこと）
const PERSON_HEADERS = ['申込ID', 'イベントID', 'イベント名', '氏名', '区分', '状態', '回答', '回答データ'];
const PS = { APP: 0, EVENT: 1, EVNAME: 2, NAME: 3, KIND: 4, STATUS: 5, ANSWERS_TEXT: 6, ANSWERS: 7 };

// 「質問」シート（イベントごとの質問。1行＝1問。担当者メニューから作る）
const QUESTION_HEADERS = ['イベントID', '質問ID', '順番', '対象', '形式', '質問文', '選択肢', '必須'];
const QS = { EVENT: 0, ID: 1, ORDER: 2, SCOPE: 3, TYPE: 4, TEXT: 5, OPTIONS: 6, REQUIRED: 7 };
const Q_SCOPES = ['世帯', '1人ずつ'];          // 申込（世帯）で1回答える／参加者1人ずつ答える
const Q_TYPES = ['記入', '1つ選ぶ', '複数選ぶ'];
const MAX_QUESTIONS = 10;

// 「担当者」シートの列（所属部は「教育部,成年部」のようにカンマ区切りで複数可）
const STAFF_HEADERS = ['LINEユーザーID', '氏名', '登録日時', '所属部'];
const SF = { USER: 0, NAME: 1, CREATED: 2, DEPTS: 3 };

// 「部」シートの列と初期値（合言葉は setup で自動作成）
const DEPT_HEADERS = ['部名', '合言葉', '管理者'];
const DEPT_DEFAULTS = [
  ['総務部', 'はい'], ['教育部', ''], ['成年部', ''], ['防災部', ''],
  ['生活環境部', ''], ['シニアクラブ', ''], ['女性部', ''],
];

const EV_STATUS = { OPEN: '受付中', CLOSED: '締切', CANCELED: '中止' };
// 「統合」＝追加分が繰り上がって、元の申込にまとめられたもの
const AP_STATUS = { ACTIVE: '申込', WAIT: 'キャンセル待ち', CANCELED: 'キャンセル', MERGED: '統合' };
// 参加者の区分。「子ども」は第6版までの区分（古いデータの表示用に残す）
const KINDS = ['大人', '中学生', '小学生', '未就学児'];
const OLD_CHILD = '子ども';
// 申込の変更で参加者から外れた人（参加者シートの状態）
const PS_REMOVED = '変更で削除';

// 「設定」シートの項目と初期値
const CONF_DEFAULTS = [
  ['問い合わせ先', '（要変更）桜台自治会 総務部', 'LINEのお知らせと申込画面に表示します'],
  ['1申込あたりの人数上限', 10, '1回の申込で登録できる参加者の上限'],
  ['キャンセル待ち', '受け付ける', '「受け付けない」にすると、定員を超えた申込は断ります'],
  ['処理時間の記録', 'する', '「する」にすると、画面からの操作ごとにかかった時間を「処理時間」シートに記録します。調べ終わったら「しない」に'],
  ['担当者への新着通知', 'しない', '「する」にすると、申込のたびに担当部の担当者と管理者へLINEで知らせます（送信通数が増えます）'],
];

/* ============================================================
 * 初期設定（最初に1回、版を上げたときにもう1回実行）
 * ============================================================ */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const ev = ensureSheet_(ss, SH.EVENT, EVENT_HEADERS);
  ev.getRange(2, EV.DATE + 1, ev.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd');
  ev.getRange(2, EV.DEADLINE + 1, ev.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd');
  ev.getRange(2, EV.CREATED + 1, ev.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  setListValidation_(ev, EV.STATUS, Object.values(EV_STATUS));
  setListValidation_(ev, EV.ADDR_REQ, REQ_VALUES);
  setListValidation_(ev, EV.PHONE_REQ, REQ_VALUES);

  const ap = ensureSheet_(ss, SH.APP, APP_HEADERS);
  ap.getRange(2, AP.PHONE + 1, ap.getMaxRows() - 1, 1).setNumberFormat('@');
  ap.getRange(2, AP.CREATED + 1, ap.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  ap.getRange(2, AP.UPDATED + 1, ap.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  setListValidation_(ap, AP.STATUS, Object.values(AP_STATUS));
  setListValidation_(ap, AP.ROUTE, [ROUTE_LINE].concat(PROXY_ROUTES));

  const ps = ensureSheet_(ss, SH.PERSON, PERSON_HEADERS);
  setListValidation_(ps, PS.KIND, KINDS.concat(OLD_CHILD));
  setListValidation_(ps, PS.STATUS, Object.values(AP_STATUS).concat(PS_REMOVED));

  ensureSheet_(ss, SH.STAFF, STAFF_HEADERS);
  const qsh = ensureSheet_(ss, SH.QUESTION, QUESTION_HEADERS);
  setListValidation_(qsh, QS.SCOPE, Q_SCOPES);
  setListValidation_(qsh, QS.TYPE, Q_TYPES);

  // 部の一覧と、部ごとの合言葉
  const dept = ensureSheet_(ss, SH.DEPT, DEPT_HEADERS);
  if (dept.getLastRow() < 2) {
    dept.getRange(2, 1, DEPT_DEFAULTS.length, 3).setValues(DEPT_DEFAULTS.map(([n, admin]) => [n, '', admin]));
  }
  dept.getRange(2, 2, dept.getMaxRows() - 1, 1).setNumberFormat('@');
  const used = {};
  dataRows_(dept, 3).forEach((r, i) => {
    const code = String(r[1]).trim();
    if (String(r[0]).trim() && !code) {
      let c;
      do { c = randomCode_(6); } while (used[c]);
      dept.getRange(i + 2, 2).setValue(c);
      used[c] = true;
    } else if (code) {
      used[code] = true;
    }
  });
  dept.autoResizeColumns(1, 3);
  const deptNames = dataRows_(dept, 1).map(r => String(r[0]).trim()).filter(Boolean);
  if (deptNames.length) setListValidation_(ev, EV.DEPT, deptNames);

  const conf = ensureSheet_(ss, SH.CONF, ['項目', '値', '説明']);
  const existing = dataRows_(conf, 1).map(r => String(r[0]));
  CONF_DEFAULTS.forEach(([key, value, note]) => {
    if (existing.indexOf(key) < 0) conf.appendRow([key, value, note]);
  });
  // 第2版までの1つだけの合言葉は使わなくなったので、説明を書き換える
  existing.forEach((key, i) => {
    if (key === '担当者の合言葉') conf.getRange(i + 2, 3).setValue('第3版からは使いません（合言葉は「部」シートで部ごとに設定）');
  });
  conf.autoResizeColumns(1, 3);

  // 最初からある空のシートを消す
  ['シート1', 'Sheet1'].forEach(name => {
    const s = ss.getSheetByName(name);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
}

// シートがなければ作り、見出しが足りなければ右に書き足す（既存の見出しとデータは変えない）
function ensureSheet_(ss, name, headers) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  const width = Math.max(sh.getLastColumn(), headers.length);
  const current = sh.getLastRow() > 0 ? sh.getRange(1, 1, 1, width).getValues()[0] : [];
  headers.forEach((h, i) => {
    if (!String(current[i] == null ? '' : current[i]).trim()) sh.getRange(1, i + 1).setValue(h).setFontWeight('bold');
  });
  if (sh.getFrozenRows() === 0) sh.setFrozenRows(1);
  return sh;
}

function setListValidation_(sh, col, list) {
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(false).build();
  sh.getRange(2, col + 1, sh.getMaxRows() - 1, 1).setDataValidation(rule);
}

/* ============================================================
 * スプレッドシートのメニュー
 * ============================================================ */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('イベント申込')
    .addItem('名簿シートを作る（選んだイベント）', 'rosterFromMenu')
    .addItem('キャンセル待ちの繰り上げを実行', 'promoteAllFromMenu')
    .addSeparator()
    .addItem('終わったイベントを「過去_」シートに移す', 'archiveFromMenu')
    .addToUi();
}

// 終わったイベントと、その申込・参加者を「過去_イベント」「過去_申込」「過去_参加者」シートに移す。
// 毎回読む行数が増え続けないようにするため（年度末などに実行）
function archiveFromMenu() {
  changed_();
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('終わったイベントを移す',
    '開催日から何日以上たったイベントを移しますか？（数字で。例：30）\n移したデータは「過去_」で始まるシートに残ります。',
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const days = Number(toHalfWidth_(res.getResponseText()).trim());
  if (!(Number.isInteger(days) && days >= 1)) {
    ui.alert('1以上の日数を数字で入れてください。');
    return;
  }
  const cutoff = Utilities.formatDate(new Date(Date.now() - days * 86400000), TZ, 'yyyy-MM-dd');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let r;
  try {
    r = archiveBefore_(cutoff);
  } finally {
    lock.releaseLock();
  }
  ui.alert(r.events
    ? `開催日が${dateJa_(cutoff)}より前のイベント${r.events}件と、申込${r.apps}件、参加者${r.persons}人分を移しました。`
    : '移すイベントはありませんでした。');
}

// 開催日が cutoff（yyyy-MM-dd）より前のイベントを移す
function archiveBefore_(cutoff) {
  const ids = {};
  readEvents_().forEach(ev => { if (ev.date && ev.date < cutoff) ids[ev.id] = true; });
  if (!Object.keys(ids).length) return { events: 0, apps: 0, persons: 0 };
  // 先に「過去_」へ書き写してから、元のシートを詰め直す
  const persons = moveRows_(SH.PERSON, PERSON_HEADERS, r => ids[String(r[PS.EVENT])]);
  const apps = moveRows_(SH.APP, APP_HEADERS, r => ids[String(r[AP.EVENT])]);
  const events = moveRows_(SH.EVENT, EVENT_HEADERS, r => ids[String(r[EV.ID])]);
  flush_();
  return { events, apps, persons };
}

function moveRows_(name, headers, pred) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = sheet_(name);
  const rows = dataRows_(sh, headers.length);
  const move = rows.filter(pred);
  if (!move.length) return 0;
  const keep = rows.filter(r => !pred(r));
  const arc = ensureSheet_(ss, '過去_' + name, headers);
  const start = arc.getLastRow() + 1;
  if (name === SH.APP) arc.getRange(start, AP.PHONE + 1, move.length, 1).setNumberFormat('@');
  arc.getRange(start, 1, move.length, headers.length).setValues(move);
  SpreadsheetApp.flush(); // 書き写しが済んでから元を消す
  sh.getRange(2, 1, rows.length, headers.length).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, headers.length).setValues(keep);
  return move.length;
}

// 「イベント」シートで選んだ行のイベントの名簿を、印刷用のシートに書き出す
function rosterFromMenu() {
  changed_();
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getActiveSheet();
  const range = sh.getActiveRange();
  const row = range ? range.getRow() : 0;
  if (sh.getName() !== SH.EVENT || row < 2) {
    ui.alert('「イベント」シートで、名簿を作りたいイベントの行をどこか1か所選んでから、もう一度実行してください。');
    return;
  }
  const ev = readEvents_().find(e => e.row === row);
  if (!ev) {
    ui.alert('選んだ行にイベントがありません。');
    return;
  }
  const out = writeRoster_(ev);
  ss.setActiveSheet(out);
  ui.alert(`「${out.getName()}」シートを作りました。\n\n` +
    '印刷は「ファイル」→「印刷」で、次のようにしてください。\n' +
    '・用紙サイズ：A4　・ページの向き：横\n' +
    '・倍率：幅に合わせる\n' +
    '・「ヘッダーとフッター」→「固定行を各ページに表示」にチェック');
}

// 名簿シートを作る（同じ名前のシートがあれば作り直す）。作ったシートを返す
function writeRoster_(ev) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const name = ('名簿 ' + ev.name.replace(/[\[\]\*\?\/\\:']/g, '')).slice(0, 90);
  let sh = ss.getSheetByName(name);
  if (sh) {
    sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).breakApart();
    sh.clear();
  } else {
    sh = ss.insertSheet(name);
  }

  // 1人ずつの質問があるときだけ「回答」列を入れる
  const hasPer = questionsOf_(ev.id).some(q => q.scope === '1人ずつ');
  const texts = answerTexts_(ev.id);
  const COLS = [['No', 40], ['氏名', 150], ['区分', 80]]
    .concat(hasPer ? [['回答', 200]] : [])
    .concat([['受付', 50], ['代表者', 130], ['住所', 220], ['電話番号', 120], ['備考', 220]]);
  const HEAD = COLS.map(c => c[0]);
  const W = HEAD.length;
  const col = h => HEAD.indexOf(h) + 1; // 1始まりの列番号
  const pad = row => row.concat(Array(W - row.length).fill(''));
  const apps = readApps_().filter(a => a.eventId === ev.id);
  const persons = readPersons_();
  const active = apps.filter(a => a.status === AP_STATUS.ACTIVE).sort((a, b) => (a.createdMs - b.createdMs) || (a.row - b.row));
  const waiting = waitQueue_(apps, ev.id);
  const st = eventStats_(apps, ev.id);
  const now = Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd HH:mm');

  const values = [];
  const tables = [];   // [見出し行, 最終行]
  const merges = [];   // [開始行, 行数]
  const groups = [];   // 世帯の最初の行
  values.push(pad([`${ev.name} 参加者名簿`]));
  values.push(pad([`開催日：${dateJa_(ev.date)}${ev.time ? ' ' + ev.time : ''}` +
    (ev.place ? `　場所：${ev.place}` : '') + (ev.dept ? `　担当：${ev.dept}` : '')]));
  const activeKinds = kindCounts_([].concat(...active.map(a => personsOf_(persons, a))));
  values.push(pad([`参加決定 ${st.apps}世帯・${st.people}人（${activeKinds.text}）` +
    (ev.cap ? `　定員${ev.cap}人` : '') + `　作成：${now}`]));
  answerSummary_(ev, active, persons).forEach(line => values.push(pad(['集計　' + line])));

  const section = (title, list) => {
    if (title) { values.push(pad([''])); values.push(pad([title])); }
    const head = values.length + 1;
    values.push(HEAD);
    let no = 1;
    if (!list.length) values.push(pad(['', '（なし）']));
    list.forEach(a => {
      let ps = personsOf_(persons, a);
      if (!ps.length) ps = [{ name: a.name, kind: '', answersText: '' }];
      const start = values.length + 1;
      const note = [a.route !== ROUTE_LINE ? a.route + '受付' : '', a.parentId ? '追加分' : '', texts.app(a), a.note]
        .filter(Boolean).join('　');
      ps.forEach((p, i) => {
        const row = [no++, p.name, p.kind].concat(hasPer ? [texts.person(p)] : [])
          .concat(['□', i === 0 ? a.name : '', i === 0 ? a.address : '', i === 0 ? a.phone : '', i === 0 ? note : '']);
        values.push(row);
      });
      groups.push(start);
      if (ps.length > 1) merges.push([start, ps.length]);
    });
    tables.push([head, values.length]);
  };
  section('', active);
  if (waiting.length) section('キャンセル待ち（上から順番）', waiting);

  sh.getRange(1, col('電話番号'), values.length, 1).setNumberFormat('@'); // 電話番号の先頭の0を残す
  sh.getRange(1, 1, values.length, W).setValues(values).setVerticalAlignment('middle').setFontSize(11);
  sh.getRange(1, 1).setFontSize(15).setFontWeight('bold');
  tables.forEach(([head, last]) => {
    sh.getRange(head, 1, 1, W).setFontWeight('bold').setBackground('#e8efe9').setHorizontalAlignment('center');
    sh.getRange(head, 1, last - head + 1, W).setBorder(true, true, true, true, true, true);
    if (head > 4) sh.getRange(head - 1, 1).setFontWeight('bold');
  });
  groups.forEach(r => sh.getRange(r, 1, 1, W)
    .setBorder(true, null, null, null, null, null, '#000000', SpreadsheetApp.BorderStyle.SOLID_MEDIUM));
  const household = ['代表者', '住所', '電話番号', '備考'].map(col);
  merges.forEach(([r, n]) => household.forEach(c => sh.getRange(r, c, n, 1).mergeVertically()));
  tables.forEach(([head, last]) => {
    if (last > head) {
      [col('No'), col('区分'), col('受付')].forEach(c => sh.getRange(head + 1, c, last - head, 1).setHorizontalAlignment('center'));
    }
  });
  ['住所', '備考'].concat(hasPer ? ['回答'] : []).forEach(h => sh.getRange(1, col(h), values.length, 1).setWrap(true));
  // 見出しの上の説明行（1列目に長い文）は折り返さない
  sh.getRange(1, 1, tables[0][0] - 1, 1).setWrap(false);
  COLS.forEach(([, w], i) => sh.setColumnWidth(i + 1, w));
  sh.setFrozenRows(tables[0][0]);
  return sh;
}

// シートで定員を直接増やしたときなどに、メニューから実行する
function promoteAllFromMenu() {
  changed_();
  const today = today_();
  let total = 0;
  readEvents_()
    .filter(ev => ev.date >= today && ev.status !== EV_STATUS.CANCELED)
    .forEach(ev => { total += promoteAndNotify_(ev.id).length; });
  SpreadsheetApp.getUi().alert(total ? `${total}件をキャンセル待ちから繰り上げ、お知らせを送りました。` : '繰り上げられる申込はありませんでした。');
}

/* ============================================================
 * 申込画面からの呼び出し口
 * 画面は JSON を text/plain で POST します（{action, idToken, ...}）。
 * ============================================================ */
const ACTIONS = {
  init: actInit_,
  whoami: actWhoami_,
  events: actEvents_,
  apply: actApply_,
  update: actUpdate_,
  mine: actMine_,
  cancel: actCancel_,
  staffRegister: actStaffRegister_,
  staffEvents: actStaffEvents_,
  staffAddEvent: actStaffAddEvent_,
  staffUpdateEvent: actStaffUpdateEvent_,
  staffSetEventStatus: actStaffSetEventStatus_,
  staffSetCapacity: actStaffSetCapacity_,
  staffApplicants: actStaffApplicants_,
  staffProxyApply: actStaffProxyApply_,
  staffUpdate: actStaffUpdate_,
  staffCancel: actStaffCancel_,
};

function doPost(e) {
  changed_();
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'リクエストの形式が正しくありません。' });
  }
  try {
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, req.action)) fail_('不明な操作です。');
    const t0 = Date.now();
    const userId = verifyIdToken_(req.idToken);
    const t1 = Date.now();
    const result = ACTIONS[req.action](userId, req);
    logTiming_(req.action, userId, t1 - t0, Date.now() - t1);
    return json_(Object.assign({ ok: true }, result));
  } catch (err) {
    if (err && err.userMessage) return json_(Object.assign({ ok: false, error: err.userMessage }, err.extra || {}));
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: 'サーバーでエラーが起きました。時間をおいてもう一度お試しください。' });
  }
}

// 処理にかかった時間を「処理時間」シートに1行ずつ書く。
// （ウェブアプリとして呼ばれた処理のログは「実行数」の画面に出ないため、シートに残す）
// 「設定」シートの「処理時間の記録」を「しない」にすると止まる
function logTiming_(action, userId, verifyMs, workMs) {
  try {
    if (!getSettings_().timingLog) return;
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('処理時間');
    if (!sh) {
      sh = ss.insertSheet('処理時間');
      sh.appendRow(['日時', '操作', '本人確認(ms)', '処理(ms)', '合計(ms)', '担当者']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), ACTION_NAMES[action] || action, verifyMs, workMs, verifyMs + workMs,
      readStaff_().some(s => s.userId === userId) ? '○' : '']);
  } catch (err) {
    console.warn('処理時間の記録に失敗 ' + err);
  }
}

const ACTION_NAMES = {
  init: '画面を開く', events: 'イベント一覧', whoami: '利用者確認', apply: '申込', update: '申込の変更',
  mine: 'わたしの申込', cancel: '取り消し', staffRegister: '担当者登録', staffEvents: '担当者メニュー',
  staffAddEvent: 'イベント登録', staffUpdateEvent: 'イベントの編集', staffSetEventStatus: '締切・中止', staffSetCapacity: '定員の変更',
  staffApplicants: '申込者一覧', staffProxyApply: '代理申込', staffUpdate: '代理申込の変更',
  staffCancel: '代理申込の取り消し',
};

function doGet() {
  return json_({ ok: true, message: '桜台自治会 イベント申込システムは動いています。' });
}

/* ============================================================
 * 参加者向けの操作
 * ============================================================ */

// 画面を開いたときの最初の1回：担当者かどうか＋イベント一覧をまとめて返す
function actInit_(userId) {
  return Object.assign(actWhoami_(userId), actEvents_(userId));
}

// 担当者かどうかと、前回の代表者情報（入力を楽にするため）
function actWhoami_(userId) {
  const mine = readApps_().filter(a => a.userId === userId);
  mine.sort((a, b) => b.createdMs - a.createdMs);
  const last = mine.length ? { name: mine[0].name, address: mine[0].address, phone: mine[0].phone } : null;
  return Object.assign({ last }, staffInfo_(getStaff_(userId)));
}

// 受付中・開催前のイベント一覧
// mode: 'apply'＝そのまま申込できる / 'wait'＝キャンセル待ちでのみ申込できる / null＝申し込めない
function actEvents_(userId) {
  const today = today_();
  const conf = getSettings_();
  const apps = readApps_();
  const applied = {};
  apps.forEach(a => {
    // 参加決定と追加分のキャンセル待ちの両方があるときは「申込」を優先して出す
    if (a.userId === userId && isLive_(a) && applied[a.eventId] !== AP_STATUS.ACTIVE) applied[a.eventId] = a.status;
  });

  const events = readEvents_()
    .filter(ev => ev.status === EV_STATUS.OPEN && ev.date && ev.date >= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map(ev => {
      const st = eventStats_(apps, ev.id);
      const state = eventState_(ev, st.people, today);
      const remaining = ev.cap ? Math.max(0, ev.cap - st.people) : null;
      return Object.assign(publicEvent_(ev), {
        remaining,
        waiting: st.waitApps,
        state,
        mode: applyMode_(ev, st, state, conf),
        applied: applied[ev.id] || null,
      });
    });
  return { events, maxPeople: conf.maxPeople };
}

// 申込
// allowWaitlist: 定員を超えたときにキャンセル待ちでよいと本人が了承したら true
function actApply_(userId, req) {
  const conf = getSettings_();
  const { name, address, phone, note, participants, n, adults, children, counts } = parseApplicant_(req, conf);
  let appAnswers = { answers: {}, text: '' };

  let ev, id, status, position = 0;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ev = findEvent_(req.eventId);
    checkContact_(ev, { address, phone });
    attachAnswers_(ev, { participants }, req, ans => { appAnswers = ans; });
    const today = today_();
    const apps = readApps_();
    const st = eventStats_(apps, ev.id);
    const state = eventState_(ev, st.people, today);
    const mode = applyMode_(ev, st, state, conf);
    if (!mode) fail_(`「${ev.name}」は${state}のため申し込めません。`);
    if (apps.some(a => a.eventId === ev.id && a.userId === userId && isLive_(a))) {
      fail_('このイベントにはすでに申し込んでいます。人数を変えるときは、「わたしの申込」から取り消してから申し込み直してください。');
    }

    // 入りきるか（キャンセル待ちの人がいれば、その後ろに並ぶ）
    const fits = !ev.cap || (st.waitApps === 0 && st.people + n <= ev.cap);
    if (fits) {
      status = AP_STATUS.ACTIVE;
    } else {
      if (!conf.waitlist) {
        fail_(`定員まで残り${Math.max(0, ev.cap - st.people)}人のため、${n}人では申し込めません。`);
      }
      if (!req.allowWaitlist) {
        const why = st.waitApps > 0
          ? `すでにキャンセル待ちの方が${st.waitApps}組いるため`
          : `定員まで残り${Math.max(0, ev.cap - st.people)}人のため`;
        fail_(`${why}、キャンセル待ちでの受付になります。キャンセル待ちで申し込みますか？`, { needWaitlist: true });
      }
      status = AP_STATUS.WAIT;
      position = st.waitApps + 1;
    }

    id = newId_('A');
    const now = new Date();
    const ap = sheet_(SH.APP);
    const apRow = ap.getLastRow() + 1;
    ap.getRange(apRow, AP.PHONE + 1).setNumberFormat('@');
    ap.getRange(apRow, 1, 1, APP_HEADERS.length).setValues([padRow_([
      id, now, ev.id, ev.name, name, address, phone, n, adults, children, note, status, userId, now,
      '', '', '', '', ROUTE_LINE, '', appAnswers.text, JSON.stringify(appAnswers.answers),
    ], APP_HEADERS.length)]);
    writeCounts_(ap, apRow, participants);
    const ps = sheet_(SH.PERSON);
    ps.getRange(ps.getLastRow() + 1, 1, n, PERSON_HEADERS.length)
      .setValues(participants.map(p => personRow_(id, ev, p, status)));
    flush_();
  } finally {
    lock.releaseLock();
  }

  const waitlisted = status === AP_STATUS.WAIT;
  const lines = [`${name} 様`];
  if (waitlisted) {
    lines.push(`「${ev.name}」のお申し込みを、キャンセル待ち（${position}番目）で受け付けました。`,
      '参加できることになったら、このLINEでお知らせします。');
  } else {
    lines.push(`「${ev.name}」のお申し込みを受け付けました。`);
  }
  lines.push('', `開催日：${dateJa_(ev.date)}${ev.time ? ' ' + ev.time : ''}`);
  if (ev.place) lines.push(`場所：${ev.place}`);
  lines.push(
    `参加者：${n}人（${counts.text}）`,
    `申込番号：${id}`,
    '',
    '取り消しは、申込画面の「わたしの申込」からできます。',
    `お問い合わせ：${conf.contact}`
  );
  const notified = push_(userId, lines.join('\n'));

  if (conf.notifyStaff) {
    const head = waitlisted ? '【キャンセル待ち】' : '【新しい申込】';
    const text = `${head}${ev.name}\n${name} 様 ほか 計${n}人（${counts.text}）`;
    pushAll_(staffForEvent_(ev).map(s => ({ to: s.userId, text })));
  }
  return { id, notified, waitlisted, position };
}

// 申込・変更の入力を確かめて整える
function parseApplicant_(req, conf) {
  const name = clean_(req.name, 40);
  const address = clean_(req.address, 100);
  const phone = normalizePhone_(req.phone);
  const note = clean_(req.note, 300);
  if (!name) fail_('代表者の氏名を入力してください。');
  // 住所・電話番号を必須にするかはイベントごとに違うので、ここでは形だけ確かめる（checkContact_ で必須を確かめる）
  if (phone && !/^[0-9-]{10,13}$/.test(phone)) fail_('電話番号を数字で入力してください（例：0198-12-3456）。');

  const list = Array.isArray(req.participants) ? req.participants : [];
  const participants = list.map(p => ({ name: clean_(p && p.name, 40), kind: p && p.kind }));
  if (!participants.length) fail_('参加者を1人以上入力してください。');
  if (participants.length > conf.maxPeople) fail_(`1回の申込は${conf.maxPeople}人までです。`);
  participants.forEach((p, i) => {
    if (!p.name) fail_(`${i + 1}人目の参加者の氏名を入力してください。`);
    if (KINDS.indexOf(p.kind) < 0) fail_(`${i + 1}人目の参加者の区分（${KINDS.join('／')}）を選んでください。`);
  });
  const c = kindCounts_(participants);
  return { name, address, phone, note, participants, n: c.n, adults: c.adult, children: c.child, counts: c };
}

// 申込内容の変更（本人のみ）
//   人数を増やす：申込締切まで。
//     参加決定の申込で、増やした人が定員に入りきらない（またはキャンセル待ちの人がいる）ときは、
//     本人の了承を得て、追加した人だけを「追加分」のキャンセル待ちにする（元の参加者の席はそのまま）。
//     追加分が繰り上がると、元の申込にまとめる。
//     キャンセル待ちの申込は、締切までなら増やせる（順番は変わらない）。
//   減らす・氏名や区分・連絡先・備考の修正：開催日の前日まで
//   減らしたときは、空いた分だけキャンセル待ちを繰り上げる
//   画面からは、もとからいた参加者に orig: true が付いて届く
function actUpdate_(userId, req) {
  return updateApp_(req, { userId });
}

// 申込の変更の本体。opts.userId＝本人が変更 / opts.staff＝担当者が代理申込を変更
//   担当者のときは：開催日の当日まで変更でき、申込締切を過ぎても人数を増やせる（定員の判定はする）
function updateApp_(req, opts) {
  const staff = opts.staff || null;
  const conf = getSettings_();
  const input = parseApplicant_(req, conf);
  const rawList = Array.isArray(req.participants) ? req.participants : [];
  const hasFlags = rawList.some(p => p && typeof p.orig === 'boolean');
  input.participants.forEach((p, i) => {
    // 印のない古い画面から来たときは、先頭から元の人数分を「もとからいた人」とみなす
    p.orig = hasFlags ? !!(rawList[i] && rawList[i].orig) : false;
  });

  let app, ev, position = 0, extra = null;
  let main = input.participants; // 元の申込に残す参加者
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    app = readApps_().find(a => a.id === String(req.id || ''));
    if (!app) fail_('申込が見つかりません。');
    if (staff) {
      if (app.userId) fail_('LINEで申し込んだ方の申込は、本人が「わたしの申込」から変更します。');
    } else if (app.userId !== opts.userId) {
      fail_('申込が見つかりません。');
    }
    if (!isLive_(app)) fail_('この申込はすでに取り消されています。');
    ev = findEvent_(app.eventId);
    if (staff) requireManage_(staff, ev);
    checkContact_(ev, input);
    attachAnswers_(ev, input, req, ans => { input.appAnswers = ans; });
    const today = today_();
    if (ev.status === EV_STATUS.CANCELED) fail_('このイベントは中止になったため、変更できません。');
    if (!ev.date || ev.date < today || (!staff && ev.date === today)) {
      fail_(staff ? '開催日を過ぎた申込は変更できません。' : '開催日の当日は変更できません。取り消しはできます。');
    }

    if (!hasFlags) input.participants.forEach((p, i) => { p.orig = i < app.count; });
    // もとからいた人（最大で元の人数まで）と、新しく加えた人に分ける
    const kept = input.participants.filter(p => p.orig).slice(0, app.count);
    const added = input.participants.filter(p => kept.indexOf(p) < 0);

    if (input.n > app.count || (added.length && app.status === AP_STATUS.ACTIVE)) {
      const apps = readApps_();
      const st = eventStats_(apps, ev.id);
      const accepting = ev.status === EV_STATUS.OPEN && !(ev.deadline && today > ev.deadline);
      if (input.n > app.count && !accepting && !staff) {
        fail_(`申込の受付が終わっているため、人数は増やせません（減らすことはできます）。お問い合わせ：${conf.contact}`);
      }
      const fits = !ev.cap || (st.waitApps === 0 && st.people - app.count + input.n <= ev.cap)
        || input.n <= app.count; // 入れ替えだけなら席は増えない
      if (app.status === AP_STATUS.ACTIVE && !fits) {
        if (!conf.waitlist) {
          fail_(`定員に空きがないため、人数を増やせません。お問い合わせ：${conf.contact}`);
        }
        if (!kept.length) {
          fail_('もとの参加者を全員外して別の方を加えることはできません。取り消してから申し込み直してください。');
        }
        // 自分の追加分がすでにキャンセル待ちにあれば、その後ろに足す
        const myExtra = waitQueue_(apps, ev.id).find(w => w.parentId === app.id);
        const pos = myExtra
          ? waitQueue_(apps, ev.id).findIndex(w => w.id === myExtra.id) + 1
          : st.waitApps + 1;
        if (!req.allowWaitlist) {
          const why = st.waitApps > 0 ? 'キャンセル待ちの方がいるため' : `定員まで残り${Math.max(0, ev.cap - st.people)}人のため`;
          fail_(`${why}、追加した${added.length}人（${added.map(p => p.name).join('、')}）は、` +
            `キャンセル待ち（${pos}番目）になります。もとの${kept.length}人の参加は決まったままです。` +
            'この内容で変更しますか？', { needWaitlist: true });
        }
        main = kept;
        extra = { list: added, into: myExtra || null };
      }
    }

    const now = new Date();

    // 元の申込を書き換える
    const ap = sheet_(SH.APP);
    ap.getRange(app.row, AP.NAME + 1, 1, 3).setValues([[input.name, input.address, input.phone]]);
    writeCounts_(ap, app.row, main);
    ap.getRange(app.row, AP.NOTE + 1).setValue(input.note);
    ap.getRange(app.row, AP.ANSWERS_TEXT + 1, 1, 2)
      .setValues([[input.appAnswers.text, JSON.stringify(input.appAnswers.answers)]]);
    ap.getRange(app.row, AP.UPDATED + 1).setValue(now);
    rewritePersons_(app, ev, main, readPersons_());

    // 追加分をキャンセル待ちにする
    if (extra) {
      if (extra.into) {
        const all = personsOf_(readPersons_(), extra.into)
          .map(p => ({ name: p.name, kind: p.kind, answers: p.answers, answersText: p.answersText })).concat(extra.list);
        ap.getRange(extra.into.row, AP.NAME + 1, 1, 3).setValues([[input.name, input.address, input.phone]]);
        writeCounts_(ap, extra.into.row, all);
        ap.getRange(extra.into.row, AP.UPDATED + 1).setValue(now);
        rewritePersons_(extra.into, ev, all, readPersons_());
        extra.id = extra.into.id;
      } else {
        const ec = kindCounts_(extra.list);
        extra.id = newId_('A');
        const row = ap.getLastRow() + 1;
        ap.getRange(row, AP.PHONE + 1).setNumberFormat('@');
        ap.getRange(row, 1, 1, APP_HEADERS.length).setValues([padRow_([
          extra.id, now, ev.id, ev.name, input.name, input.address, input.phone,
          ec.n, ec.adult, ec.child, '', AP_STATUS.WAIT, app.userId, now, app.id,
          '', '', '', app.route, staff ? staff.name : app.enteredBy,
          input.appAnswers.text, JSON.stringify(input.appAnswers.answers),
        ], APP_HEADERS.length)]);
        writeCounts_(ap, row, extra.list);
        const ps = sheet_(SH.PERSON);
        ps.getRange(ps.getLastRow() + 1, 1, ec.n, PERSON_HEADERS.length)
          .setValues(extra.list.map(p => personRow_(extra.id, ev, p, AP_STATUS.WAIT)));
      }
    }
    flush_();

    const queue = waitQueue_(readApps_(), ev.id);
    if (app.status === AP_STATUS.WAIT) position = queue.findIndex(w => w.id === app.id) + 1;
    if (extra) extra.position = queue.findIndex(w => w.id === extra.id) + 1;
  } finally {
    lock.releaseLock();
  }

  const mc = kindCounts_(main);
  const lines = [
    `${input.name} 様`,
    `「${ev.name}」のお申し込み内容を変更しました。`,
    '',
    `開催日：${dateJa_(ev.date)}${ev.time ? ' ' + ev.time : ''}`,
    `${app.status === AP_STATUS.WAIT ? '参加者' : '参加決定'}：${mc.n}人（${mc.text}）`,
  ];
  if (app.status === AP_STATUS.WAIT) lines.push(`キャンセル待ち：${position}番目`);
  if (extra) {
    lines.push(`追加の${extra.list.length}人（${extra.list.map(p => p.name).join('、')}）：キャンセル待ち ${extra.position}番目`,
      '追加の方の参加が決まったら、このLINEでお知らせします。');
  }
  lines.push(`申込番号：${app.id}`, '', `お問い合わせ：${conf.contact}`);
  // 代理申込（LINEなし）は本人に送れないので送らない
  const notified = app.userId ? push_(app.userId, lines.join('\n')) : false;

  if (conf.notifyStaff && input.n !== app.count) {
    const text = `【人数の変更】${ev.name}\n${input.name} 様 ${app.count}人 → ${mc.n}人` +
      (extra ? `（ほかに追加分${extra.list.length}人がキャンセル待ち）` : '');
    pushAll_(staffForEvent_(ev).map(s => ({ to: s.userId, text })));
  }
  // 減らしたときは、空いた分を繰り上げる（キャンセル待ちの先頭が小さくなった場合も含む）
  if (mc.n < app.count) promoteAndNotify_(ev.id);

  return {
    count: mc.n, breakdown: mc.text, notified,
    waitlisted: app.status === AP_STATUS.WAIT, position,
    extra: extra ? { count: extra.list.length, names: extra.list.map(p => p.name), position: extra.position } : null,
  };
}

// 申込の参加者の行を、list の内容に書き換える。
// 今の行を順に上書きし、余った行は「変更で削除」、足りない分は下に追加する
function rewritePersons_(app, ev, list, persons) {
  changed_();
  const ps = sheet_(SH.PERSON);
  const current = personsOf_(persons, app);
  list.forEach((p, i) => {
    if (i < current.length) {
      ps.getRange(current[i].row, PS.NAME + 1, 1, 5).setValues([personRow_(app.id, ev, p, app.status).slice(PS.NAME)]);
    }
  });
  current.slice(list.length).forEach(p => ps.getRange(p.row, PS.STATUS + 1).setValue(PS_REMOVED));
  const more = list.slice(current.length);
  if (more.length) {
    ps.getRange(ps.getLastRow() + 1, 1, more.length, PERSON_HEADERS.length)
      .setValues(more.map(p => personRow_(app.id, ev, p, app.status)));
  }
}

// わたしの申込（開催前のもの。キャンセル待ちを含む）
function actMine_(userId) {
  const today = today_();
  const events = indexBy_(readEvents_(), 'id');
  const persons = readPersons_();
  const apps = readApps_();
  const list = apps
    .filter(a => a.userId === userId && isLive_(a))
    .map(a => ({ a, ev: events[a.eventId] }))
    .filter(x => x.ev && x.ev.date >= today)
    .sort((x, y) => (x.ev.date < y.ev.date ? -1 : x.ev.date > y.ev.date ? 1 : 0))
    .map(({ a, ev }) => ({
      id: a.id,
      event: publicEvent_(ev),
      eventCanceled: ev.status === EV_STATUS.CANCELED,
      status: a.status,
      position: a.status === AP_STATUS.WAIT ? waitQueue_(apps, ev.id).findIndex(w => w.id === a.id) + 1 : 0,
      extra: !!a.parentId,
      name: a.name, address: a.address, phone: a.phone,
      count: a.count, breakdown: kindCounts_(personsOf_(persons, a)).text,
      note: a.note,
      answers: a.answers, answersText: answerTexts_(ev.id).app(a),
      participants: personsOf_(persons, a).map(p => ({
        name: p.name, kind: p.kind, answers: p.answers, answersText: answerTexts_(ev.id).person(p),
      })),
    }));
  return { applications: list };
}

// 申込の取り消し（本人のみ）。参加が決まっていた申込なら、キャンセル待ちを繰り上げる
function actCancel_(userId, req) {
  let app, extras = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    app = readApps_().find(a => a.id === String(req.id || ''));
    if (!app || app.userId !== userId) fail_('申込が見つかりません。');
    extras = cancelApp_(app);
  } finally {
    lock.releaseLock();
  }
  const conf = getSettings_();
  const kind = app.parentId ? '（追加分のキャンセル待ち）' : app.status === AP_STATUS.WAIT ? '（キャンセル待ち）' : '';
  push_(userId, [
    `${app.name} 様`,
    `「${app.eventName}」のお申し込み${kind}（申込番号：${app.id}）を取り消しました。`,
    extras.length ? `追加分のキャンセル待ち（${extras.reduce((n, a) => n + a.count, 0)}人）も取り消しました。` : '',
    '',
    `お問い合わせ：${conf.contact}`,
  ].filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n'));

  if (app.status === AP_STATUS.ACTIVE) promoteAndNotify_(app.eventId);
  return {};
}

// 申込を取り消す（ロックの中で呼ぶ）。元の申込なら、その追加分のキャンセル待ちも取り消す。
// 一緒に取り消した追加分の一覧を返す
function cancelApp_(app) {
  if (!isLive_(app)) fail_('この申込はすでに取り消されています。');
  const ev = readEvents_().find(e => e.id === app.eventId);
  if (ev && ev.date && ev.date < today_()) fail_('開催日を過ぎた申込は取り消せません。');
  setAppStatus_(app, AP_STATUS.CANCELED);
  const extras = readApps_().filter(a => a.parentId === app.id && isLive_(a));
  extras.forEach(a => setAppStatus_(a, AP_STATUS.CANCELED));
  return extras;
}

/* ============================================================
 * 担当者向けの操作
 * ============================================================ */

// 部の合言葉で担当者として登録。すでに登録済みなら、その部を所属部に加える
function actStaffRegister_(userId, req) {
  const name = clean_(req.name, 40);
  if (!name) fail_('お名前を入力してください。');
  const code = String(req.code || '').trim();
  const dept = code ? readDepts_().find(d => d.code && d.code === code) : null;
  if (!dept) fail_('合言葉が違います。');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_(SH.STAFF);
    const found = readStaff_().find(s => s.userId === userId);
    if (found) {
      const depts = found.depts.indexOf(dept.name) >= 0 ? found.depts : found.depts.concat(dept.name);
      sh.getRange(found.row, SF.NAME + 1).setValue(name);
      sh.getRange(found.row, SF.DEPTS + 1).setValue(depts.join(','));
    } else {
      sh.appendRow([userId, name, new Date(), dept.name]);
    changed_();
    }
    flush_();
  } finally {
    lock.releaseLock();
  }
  return Object.assign({ registered: dept.name }, staffInfo_(getStaff_(userId)));
}

// 自分が扱えるイベントの一覧と申込状況
function actStaffEvents_(userId) {
  const staff = requireStaff_(userId);
  const today = today_();
  const apps = readApps_();
  const persons = readPersons_().filter(p => p.status !== PS_REMOVED);
  const activeIds = {};
  apps.forEach(a => { if (a.status === AP_STATUS.ACTIVE) activeIds[a.id] = true; });
  const events = readEvents_()
    .filter(ev => canManage_(staff, ev))
    .sort((a, b) => {
      // 開催前を日付の早い順に、その後に開催済みを新しい順に
      const pa = a.date >= today, pb = b.date >= today;
      if (pa !== pb) return pa ? -1 : 1;
      if (pa) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
      return a.date > b.date ? -1 : a.date < b.date ? 1 : 0;
    })
    .map(ev => {
      const st = eventStats_(apps, ev.id);
      st.breakdown = kindCounts_(persons.filter(p => activeIds[p.appId])
        .filter(p => p.eventId === ev.id)).text;
      return Object.assign(publicEvent_(ev), {
        status: ev.status,
        past: ev.date < today,
        state: eventState_(ev, st.people, today),
        summary: st,
      });
    });
  return Object.assign({ events }, staffInfo_(staff));
}

// イベントの登録
function actStaffAddEvent_(userId, req) {
  const staff = requireStaff_(userId);
  const f = parseEventFields_(req, staff);
  const cap = parseCapacity_(req.capacity);
  const questions = normalizeQuestions_(req.questions);
  const id = newId_('E');
  changed_();
  sheet_(SH.EVENT).appendRow([id, f.name, toDate_(f.date), f.time, f.place, f.detail, f.deadline ? toDate_(f.deadline) : '',
    cap || '', EV_STATUS.OPEN, new Date(), f.dept, f.requireAddress ? '必須' : '任意', f.requirePhone ? '必須' : '任意']);
  if (questions.length) saveQuestions_(id, questions);
  return { id };
}

// イベントの登録・編集で共通の入力を確かめて整える
function parseEventFields_(req, staff) {
  const dept = String(req.dept || '').trim();
  if (assignableDepts_(staff).indexOf(dept) < 0) fail_('担当部を選んでください（自分の部のイベントだけ扱えます）。');
  const f = {
    dept,
    name: clean_(req.name, 60),
    date: normDate_(req.date),
    deadline: req.deadline ? normDate_(req.deadline) : '',
    time: clean_(req.time, 40),
    place: clean_(req.place, 60),
    detail: clean_(req.detail, 500),
    requireAddress: req.requireAddress !== false,
    requirePhone: req.requirePhone !== false,
  };
  if (!f.name) fail_('イベント名を入力してください。');
  if (!f.date) fail_('開催日を正しく入力してください。');
  if (f.date < today_()) fail_('開催日が過去の日付です。');
  if (req.deadline && !f.deadline) fail_('申込締切を正しく入力してください。');
  if (f.deadline && f.deadline > f.date) fail_('申込締切は開催日より前にしてください。');
  return f;
}

// イベント内容の修正（名称・日時・場所・内容・申込締切・担当部・質問）。定員は「定員を変更する」で行う。
//   notify が true なら、変わった点を申込者（キャンセル待ちを含む）に知らせる。
//   LINE以外の申込者の分は、担当者に「電話連絡のお願い」を送る
function actStaffUpdateEvent_(userId, req) {
  const staff = requireStaff_(userId);
  const f = parseEventFields_(req, staff);
  const questions = Array.isArray(req.questions) ? normalizeQuestions_(req.questions) : null;
  let ev;
  const changes = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ev = findEvent_(req.eventId);
    requireManage_(staff, ev);
    if (ev.status === EV_STATUS.CANCELED) fail_('中止したイベントは編集できません。');
    if (ev.date && ev.date < today_()) fail_('開催日を過ぎたイベントは編集できません。');

    const label = { name: 'イベント名', date: '開催日', time: '時間', place: '場所', deadline: '申込締切', detail: '内容' };
    const show = (k, v) => (k === 'date' || k === 'deadline') ? (v ? dateJa_(v) : 'なし') : (v || 'なし');
    Object.keys(label).forEach(k => {
      if (String(ev[k] || '') !== String(f[k] || '')) {
        changes.push({ key: k, label: label[k], before: show(k, ev[k]), after: show(k, f[k]) });
      }
    });

    const sh = sheet_(SH.EVENT);
    sh.getRange(ev.row, EV.NAME + 1, 1, 6).setValues([[
      f.name, toDate_(f.date), f.time, f.place, f.detail, f.deadline ? toDate_(f.deadline) : '',
    ]]);
    sh.getRange(ev.row, EV.DEPT + 1, 1, 3)
      .setValues([[f.dept, f.requireAddress ? '必須' : '任意', f.requirePhone ? '必須' : '任意']]);
    changed_();
    // イベント名が変わったら、申込・参加者シートのイベント名もそろえる
    if (f.name !== ev.name) {
      renameEventRows_(SH.APP, APP_HEADERS.length, AP.EVENT, AP.EVNAME, ev.id, f.name);
      renameEventRows_(SH.PERSON, PERSON_HEADERS.length, PS.EVENT, PS.EVNAME, ev.id, f.name);
    }
    if (questions) saveQuestions_(ev.id, questions);
    flush_();
  } finally {
    lock.releaseLock();
  }

  let notified = 0, phoned = 0;
  const visible = changes.filter(c => c.key !== 'detail');
  if (req.notify && changes.length) {
    const conf = getSettings_();
    const lines = visible.map(c => `${c.label}：${c.before} → ${c.after}`);
    if (changes.some(c => c.key === 'detail')) lines.push('内容（持ち物・注意事項など）が変わりました。申込画面でご確認ください。');
    const live = readApps_().filter(a => a.eventId === ev.id && isLive_(a));
    notified = pushAll_(live.filter(a => a.userId).map(a => ({
      to: a.userId,
      text: [`${a.name} 様`, `お申し込みいただいた「${f.name}」の内容が変わりました。`, ''].concat(lines)
        .concat(['', `お問い合わせ：${conf.contact}`]).join('\n'),
    })));
    const proxy = live.filter(a => !a.userId);
    if (proxy.length) {
      phoned = proxy.length;
      const text = [`【電話連絡のお願い】「${f.name}」の内容を変えました。`, ''].concat(lines)
        .concat(['', 'LINE以外で受け付けた方には、電話でお知らせください。'])
        .concat(proxy.map(a => `・${a.name} 様　${a.phone || '電話番号なし'}　${a.count}人`)).join('\n');
      pushAll_(staffForEvent_(Object.assign({}, ev, { dept: f.dept })).map(s => ({ to: s.userId, text })));
    }
  }
  return { changes: changes.map(c => c.label), notified, phoned };
}

// そのイベントの行の「イベント名」列を書き換える
function renameEventRows_(sheetName, width, eventCol, nameCol, eventId, name) {
  const sh = sheet_(sheetName);
  const rows = dataRows_(sh, width);
  if (!rows.length) return;
  const names = rows.map(r => [String(r[eventCol]) === eventId ? name : r[nameCol]]);
  sh.getRange(2, nameCol + 1, names.length, 1).setValues(names);
}

// 定員の変更。増やしたときはキャンセル待ちを繰り上げる
function actStaffSetCapacity_(userId, req) {
  const staff = requireStaff_(userId);
  const cap = parseCapacity_(req.capacity);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ev = findEvent_(req.eventId);
    requireManage_(staff, ev);
    if (ev.status === EV_STATUS.CANCELED) fail_('中止したイベントの定員は変えられません。');
    const st = eventStats_(readApps_(), ev.id);
    if (cap && cap < st.people) fail_(`参加が決まっている人が${st.people}人いるため、それより少なくはできません。`);
    sheet_(SH.EVENT).getRange(ev.row, EV.CAP + 1).setValue(cap || '');
    flush_();
  } finally {
    lock.releaseLock();
  }
  const promoted = promoteAndNotify_(String(req.eventId));
  return { promoted: promoted.length, promotedPeople: promoted.reduce((s, a) => s + a.count, 0) };
}

// 受付中／締切／中止の切り替え。中止のときは申込者（キャンセル待ちを含む）へ知らせる
function actStaffSetEventStatus_(userId, req) {
  const staff = requireStaff_(userId);
  const status = String(req.status || '');
  if (Object.values(EV_STATUS).indexOf(status) < 0) fail_('状態の指定が正しくありません。');
  const reason = clean_(req.reason, 200);
  let ev;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ev = findEvent_(req.eventId);
    requireManage_(staff, ev);
    if (ev.status === EV_STATUS.CANCELED && status !== EV_STATUS.CANCELED) {
      fail_('中止にしたイベントは戻せません。必要なら新しく登録し直してください。');
    }
    sheet_(SH.EVENT).getRange(ev.row, EV.STATUS + 1).setValue(status);
    changed_();
  } finally {
    lock.releaseLock();
  }

  let notified = 0;
  if (status === EV_STATUS.CANCELED && ev.status !== EV_STATUS.CANCELED) {
    const conf = getSettings_();
    const proxy = readApps_().filter(a => a.eventId === ev.id && isLive_(a) && !a.userId);
    if (proxy.length) {
      const text = [`【電話連絡のお願い】${dateJa_(ev.date)}の「${ev.name}」を中止にしました。`,
        'LINE以外で受け付けた方には、電話でお知らせください。', '']
        .concat(proxy.map(a => `・${a.name} 様　${a.phone || '電話番号なし'}　${a.count}人`)).join('\n');
      pushAll_(staffForEvent_(ev).map(s => ({ to: s.userId, text })));
    }
    notified = pushAll_(readApps_()
      .filter(a => a.eventId === ev.id && isLive_(a) && a.userId)
      .map(a => {
        const lines = [
          `${a.name} 様`,
          `${dateJa_(ev.date)}の「${ev.name}」は、中止になりました。`,
        ];
        if (reason) lines.push(`理由：${reason}`);
        lines.push('お申し込みいただいたのに申し訳ありません。', '', `お問い合わせ：${conf.contact}`);
        return { to: a.userId, text: lines.join('\n') };
      }));
  }
  return { notified };
}

/* ---------- 代理申込（紙・電話・窓口で受けた申込を担当者が登録する） ---------- */

// 代理申込の登録。担当部の担当者と管理者だけ。
//   受付日時（receivedAt）を指定すると、その日時で順番を決める（紙を受け取った日時など）
//   同じ代表者（氏名＋電話番号）の申込がすでにあれば、確認してから登録する（allowDuplicate）
//   定員を超えるときは、確認してからキャンセル待ちにする（allowWaitlist）
//   申込締切を過ぎていても登録できる（締切までに届いた紙の申込など）
function actStaffProxyApply_(userId, req) {
  const staff = requireStaff_(userId);
  const conf = getSettings_();
  const input = parseApplicant_(req, conf);
  const route = String(req.route || '');
  if (PROXY_ROUTES.indexOf(route) < 0) fail_(`受付経路（${PROXY_ROUTES.join('・')}）を選んでください。`);
  const received = parseReceivedAt_(req.receivedAt);

  let ev, id, status, position = 0;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ev = findEvent_(req.eventId);
    requireManage_(staff, ev);
    checkContact_(ev, input);
    attachAnswers_(ev, input, req, ans => { input.appAnswers = ans; });
    if (ev.status === EV_STATUS.CANCELED) fail_('中止したイベントには登録できません。');
    if (!ev.date || ev.date < today_()) fail_('開催日を過ぎたイベントには登録できません。');
    const apps = readApps_();
    if (!req.allowDuplicate) {
      const digits = v => String(v).replace(/\D/g, '');
      const key = v => String(v).replace(/\s/g, '');
      const dup = apps.find(a => a.eventId === ev.id && isLive_(a) &&
        key(a.name) === key(input.name) && digits(a.phone) === digits(input.phone));
      if (dup) {
        fail_(`同じ代表者（${dup.name} 様・${dup.phone}）の申込がすでにあります` +
          `（${dup.route === ROUTE_LINE ? 'LINEから' : dup.route + 'で受付'}・${dup.status}）。それでも登録しますか？`,
          { needConfirmDuplicate: true });
      }
    }
    const st = eventStats_(apps, ev.id);
    // 受付日時より前に並んでいるキャンセル待ちの人だけが「前にいる人」
    const ahead = waitQueue_(apps, ev.id).filter(w => w.createdMs <= received.getTime()).length;
    const fits = !ev.cap || (ahead === 0 && st.people + input.n <= ev.cap);
    if (fits) {
      status = AP_STATUS.ACTIVE;
    } else {
      if (!conf.waitlist) fail_(`定員まで残り${Math.max(0, ev.cap - st.people)}人のため、${input.n}人では登録できません。`);
      position = ahead + 1;
      if (!req.allowWaitlist) {
        fail_(`${ahead ? `この受付日時より前にキャンセル待ちの方が${ahead}組いるため` : `定員まで残り${Math.max(0, ev.cap - st.people)}人のため`}、` +
          `キャンセル待ち（${position}番目）での登録になります。登録しますか？`, { needWaitlist: true });
      }
      status = AP_STATUS.WAIT;
    }

    id = newId_('A');
    const now = new Date();
    const ap = sheet_(SH.APP);
    const row = ap.getLastRow() + 1;
    ap.getRange(row, AP.PHONE + 1).setNumberFormat('@');
    ap.getRange(row, 1, 1, APP_HEADERS.length).setValues([padRow_([
      id, received, ev.id, ev.name, input.name, input.address, input.phone,
      input.n, input.adults, input.children, input.note, status, '', now,
      '', '', '', '', route, staff.name, input.appAnswers.text, JSON.stringify(input.appAnswers.answers),
    ], APP_HEADERS.length)]);
    writeCounts_(ap, row, input.participants);
    const ps = sheet_(SH.PERSON);
    ps.getRange(ps.getLastRow() + 1, 1, input.n, PERSON_HEADERS.length)
      .setValues(input.participants.map(p => personRow_(id, ev, p, status)));
    flush_();
    if (status === AP_STATUS.WAIT) position = waitQueue_(readApps_(), ev.id).findIndex(w => w.id === id) + 1;
  } finally {
    lock.releaseLock();
  }
  return { id, waitlisted: status === AP_STATUS.WAIT, position, count: input.n, breakdown: input.counts.text };
}

// 代理申込の変更（担当部の担当者と管理者だけ。LINEで申し込んだ方の申込は変更できない）
function actStaffUpdate_(userId, req) {
  return updateApp_(req, { staff: requireStaff_(userId) });
}

// 代理申込の取り消し
function actStaffCancel_(userId, req) {
  const staff = requireStaff_(userId);
  let app, extras = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    app = readApps_().find(a => a.id === String(req.id || ''));
    if (!app) fail_('申込が見つかりません。');
    if (app.userId) fail_('LINEで申し込んだ方の申込は、本人が「わたしの申込」から取り消します。');
    requireManage_(staff, findEvent_(app.eventId));
    extras = cancelApp_(app);
  } finally {
    lock.releaseLock();
  }
  if (app.status === AP_STATUS.ACTIVE) promoteAndNotify_(app.eventId);
  return { extras: extras.length };
}

// 「2026-11-30T14:05」（画面の日時欄）→ Date。空なら今。未来の日時は受け付けない
function parseReceivedAt_(v) {
  const text = String(v == null ? '' : v).trim();
  if (!text) return new Date();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (!m) fail_('受付日時の形が正しくありません。');
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (d.getTime() > Date.now() + 60000) fail_('受付日時が未来になっています。');
  return d;
}

// 1つのイベントの申込者一覧（参加決定 → キャンセル待ち（順番どおり） → 取り消し）
function actStaffApplicants_(userId, req) {
  const staff = requireStaff_(userId);
  const ev = findEvent_(req.eventId);
  requireManage_(staff, ev);
  const texts = answerTexts_(ev.id);
  const persons = readPersons_().filter(p => p.eventId === ev.id);
  const order = { [AP_STATUS.ACTIVE]: 0, [AP_STATUS.WAIT]: 1, [AP_STATUS.CANCELED]: 2 };
  let waitNo = 0;
  const apps = readApps_()
    .filter(a => a.eventId === ev.id && a.status !== AP_STATUS.MERGED)
    .sort((a, b) => ((a.status in order ? order[a.status] : 3) - (b.status in order ? order[b.status] : 3))
      || (a.createdMs - b.createdMs))
    .map(a => ({
      id: a.id,
      created: a.createdMs ? Utilities.formatDate(new Date(a.createdMs), TZ, 'M/d HH:mm') : '',
      name: a.name, address: a.address, phone: a.phone, note: a.note,
      count: a.count, breakdown: kindCounts_(personsOf_(persons, a)).text,
      status: a.status,
      position: a.status === AP_STATUS.WAIT ? ++waitNo : 0,
      extra: !!a.parentId,
      route: a.route, enteredBy: a.enteredBy, proxy: !a.userId,
      answers: a.answers, answersText: texts.app(a),
      participants: personsOf_(persons, a).map(p => ({
        name: p.name, kind: p.kind, answers: p.answers, answersText: texts.person(p),
      })),
    }));
  const today = today_();
  return {
    event: Object.assign(publicEvent_(ev), {
      status: ev.status, canProxy: ev.status !== EV_STATUS.CANCELED && !!ev.date && ev.date >= today,
    }),
    applications: apps,
    routes: PROXY_ROUTES,
    summary: answerSummary_(ev, readApps_().filter(a => a.eventId === ev.id && a.status === AP_STATUS.ACTIVE), readPersons_()),
  };
}

/* ============================================================
 * キャンセル待ちの繰り上げ
 * ============================================================ */

// 申し込んだ順に、入りきる組を繰り上げる。先頭が入りきらなければそこで止まる。
// 繰り上げた申込の一覧を返す（お知らせは送らない）
function promote_(eventId) {
  const promoted = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ev = readEvents_().find(e => e.id === eventId);
    if (!ev || ev.status === EV_STATUS.CANCELED || (ev.date && ev.date < today_())) return promoted;
    const apps = readApps_();
    let used = eventStats_(apps, ev.id).people;
    for (const a of waitQueue_(apps, ev.id)) {
      if (ev.cap && used + a.count > ev.cap) break;
      const parent = a.parentId ? apps.find(x => x.id === a.parentId && x.status === AP_STATUS.ACTIVE) : null;
      if (parent) {
        mergeIntoParent_(a, parent);
        a.mergedInto = parent;
      } else {
        setAppStatus_(a, AP_STATUS.ACTIVE);
      }
      used += a.count;
      promoted.push(a);
    }
    if (promoted.length) flush_();
  } finally {
    lock.releaseLock();
  }
  return promoted;
}

// 繰り上がった追加分を、元の申込にまとめる（参加者の行を元の申込に移し、人数を足す）
function mergeIntoParent_(extra, parent) {
  const before = readPersons_();
  changed_();
  const now = new Date();
  const ap = sheet_(SH.APP);
  ap.getRange(parent.row, AP.UPDATED + 1).setValue(now);
  ap.getRange(extra.row, AP.STATUS + 1).setValue(AP_STATUS.MERGED);
  ap.getRange(extra.row, AP.UPDATED + 1).setValue(now);
  const ps = sheet_(SH.PERSON);
  personsOf_(before, extra).forEach(p => {
    ps.getRange(p.row, PS.APP + 1).setValue(parent.id);
    ps.getRange(p.row, PS.STATUS + 1).setValue(AP_STATUS.ACTIVE);
  });
  flush_();
  const merged = personsOf_(readPersons_(), parent);
  const c = writeCounts_(ap, parent.row, merged);
  parent.count = c.n; parent.adult = c.adult; parent.child = c.child; parent.breakdown = c.text;
}

function promoteAndNotify_(eventId) {
  const promoted = promote_(eventId);
  if (!promoted.length) return promoted;
  const ev = readEvents_().find(e => e.id === eventId);
  const conf = getSettings_();
  const persons = readPersons_();
  const messages = promoted.filter(a => a.userId).map(a => {
    if (a.mergedInto) {
      const m = a.mergedInto;
      const names = personsOf_(persons, m).slice(-a.count).map(p => p.name).join('、');
      return { to: a.userId, text: [
        `${a.name} 様`,
        `「${ev.name}」で追加してキャンセル待ちだった${a.count}人（${names}）の参加が決まりました。`,
        '',
        `開催日：${dateJa_(ev.date)}${ev.time ? ' ' + ev.time : ''}`,
        `参加決定：合わせて${m.count}人（${m.breakdown}）`,
        `申込番号：${m.id}`,
        '',
        `お問い合わせ：${conf.contact}`,
      ].join('\n') };
    }
    const lines = [
      `${a.name} 様`,
      `「${ev.name}」のキャンセル待ちから繰り上がり、参加が決まりました。`,
      '',
      `開催日：${dateJa_(ev.date)}${ev.time ? ' ' + ev.time : ''}`,
    ];
    if (ev.place) lines.push(`場所：${ev.place}`);
    lines.push(
      `参加者：${a.count}人（${kindCounts_(personsOf_(persons, a)).text}）`,
      `申込番号：${a.id}`,
      '',
      '都合が悪くなったときは、申込画面の「わたしの申込」から取り消してください。',
      `お問い合わせ：${conf.contact}`
    );
    return { to: a.userId, text: lines.join('\n') };
  });
  // LINEのない代理申込は、担当者に電話での連絡をお願いする
  const proxy = promoted.filter(a => !a.userId);
  if (proxy.length) {
    const text = [`【電話連絡のお願い】「${ev.name}」（${dateJa_(ev.date)}）`,
      'キャンセル待ちから繰り上がり、参加が決まった方がいます。電話でお知らせください。', '']
      .concat(proxy.map(a => `・${a.name} 様　${a.phone || '電話番号なし'}　${a.count}人${a.mergedInto ? '（追加分）' : ''}`)).join('\n');
    staffForEvent_(ev).forEach(s => messages.push({ to: s.userId, text }));
  }
  pushAll_(messages);
  return promoted;
}

/* ============================================================
 * 1回の処理の中で、同じシートを何度も読まないための覚え書き
 * （書き込んだら changed_() で忘れて、次に読むときに読み直す）
 * ============================================================ */
let MEMO = {};
function memo_(key, fn) {
  if (!(key in MEMO)) MEMO[key] = fn();
  return MEMO[key];
}
function changed_() { MEMO = {}; }
function flush_() { SpreadsheetApp.flush(); changed_(); }
// 呼び出し側が並べ替えても覚え書きが崩れないよう、配列は写しを返す
function readEvents_() { return memo_('events', readEventsRaw_).slice(); }
function readApps_() { return memo_('apps', readAppsRaw_).slice(); }
function readPersons_() { return memo_('persons', readPersonsRaw_).slice(); }
function readStaff_() { return memo_('staff', readStaffRaw_).slice(); }
function readDepts_() { return memo_('depts', readDeptsRaw_).slice(); }
function getSettings_() { return memo_('settings', getSettingsRaw_); }

/* ============================================================
 * シートの読み書き
 * ============================================================ */
function sheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error(`シート「${name}」がありません。setup を実行してください。`);
  return sh;
}

function dataRows_(sh, width) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, width).getValues();
}

function readEventsRaw_() {
  const sh = sheet_(SH.EVENT);
  const rows = dataRows_(sh, EVENT_HEADERS.length);
  const list = [];
  rows.forEach((r, i) => {
    const name = String(r[EV.NAME]).trim();
    if (!name) return;
    let id = String(r[EV.ID]).trim();
    if (!id) {
      // シートに直接書き込まれたイベントには、行番号から決まるIDを付ける
      id = 'E-ROW' + (i + 2);
      sh.getRange(i + 2, EV.ID + 1).setValue(id);
    }
    const cap = Number(r[EV.CAP]);
    list.push({
      row: i + 2,
      id,
      name,
      date: normDate_(r[EV.DATE]),
      time: String(r[EV.TIME]).trim(),
      place: String(r[EV.PLACE]).trim(),
      detail: String(r[EV.DETAIL]).trim(),
      deadline: normDate_(r[EV.DEADLINE]),
      cap: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0,
      status: String(r[EV.STATUS]).trim() || EV_STATUS.OPEN,
      dept: String(r[EV.DEPT] == null ? '' : r[EV.DEPT]).trim(),
      requireAddress: String(r[EV.ADDR_REQ] == null ? '' : r[EV.ADDR_REQ]).trim() !== '任意',
      requirePhone: String(r[EV.PHONE_REQ] == null ? '' : r[EV.PHONE_REQ]).trim() !== '任意',
    });
  });
  return list;
}

function readAppsRaw_() {
  return dataRows_(sheet_(SH.APP), APP_HEADERS.length).map((r, i) => ({
    row: i + 2,
    id: String(r[AP.ID]),
    createdMs: r[AP.CREATED] instanceof Date ? r[AP.CREATED].getTime() : 0,
    eventId: String(r[AP.EVENT]),
    eventName: String(r[AP.EVNAME]),
    name: String(r[AP.NAME]),
    address: String(r[AP.ADDRESS]),
    phone: String(r[AP.PHONE]),
    count: Number(r[AP.COUNT]) || 0,
    adult: Number(r[AP.ADULT]) || 0,
    child: Number(r[AP.CHILD]) || 0,
    note: String(r[AP.NOTE]),
    status: String(r[AP.STATUS]),
    userId: String(r[AP.USER]),
    parentId: String(r[AP.PARENT] == null ? '' : r[AP.PARENT]).trim(),
    route: String(r[AP.ROUTE] == null ? '' : r[AP.ROUTE]).trim() || ROUTE_LINE,
    enteredBy: String(r[AP.ENTERED_BY] == null ? '' : r[AP.ENTERED_BY]).trim(),
    answersText: String(r[AP.ANSWERS_TEXT] == null ? '' : r[AP.ANSWERS_TEXT]),
    answers: parseJson_(r[AP.ANSWERS]),
  })).filter(a => a.id);
}

function readPersonsRaw_() {
  return dataRows_(sheet_(SH.PERSON), PERSON_HEADERS.length).map((r, i) => ({
    row: i + 2,
    appId: String(r[PS.APP]),
    eventId: String(r[PS.EVENT]),
    name: String(r[PS.NAME]),
    kind: String(r[PS.KIND]),
    status: String(r[PS.STATUS]),
    answersText: String(r[PS.ANSWERS_TEXT] == null ? '' : r[PS.ANSWERS_TEXT]),
    answers: parseJson_(r[PS.ANSWERS]),
  })).filter(p => p.appId);
}

function readStaffRaw_() {
  return dataRows_(sheet_(SH.STAFF), STAFF_HEADERS.length)
    .map((r, i) => ({
      row: i + 2,
      userId: String(r[SF.USER]).trim(),
      name: String(r[SF.NAME]),
      depts: splitList_(r[SF.DEPTS]),
    }))
    .filter(s => s.userId);
}

function readDeptsRaw_() {
  return dataRows_(sheet_(SH.DEPT), DEPT_HEADERS.length)
    .map(r => ({
      name: String(r[0]).trim(),
      code: String(r[1]).trim(),
      admin: r[2] === true || /^(はい|○|〇|yes|true)$/i.test(String(r[2]).trim()),
    }))
    .filter(d => d.name);
}

/* ---------- イベントごとの質問と回答 ---------- */

function readQuestionsRaw_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SH.QUESTION);
  if (!sh) return [];
  return dataRows_(sh, QUESTION_HEADERS.length).map(r => ({
    eventId: String(r[QS.EVENT]).trim(),
    id: String(r[QS.ID]).trim(),
    order: Number(r[QS.ORDER]) || 0,
    scope: Q_SCOPES.indexOf(String(r[QS.SCOPE]).trim()) >= 0 ? String(r[QS.SCOPE]).trim() : '世帯',
    type: Q_TYPES.indexOf(String(r[QS.TYPE]).trim()) >= 0 ? String(r[QS.TYPE]).trim() : '記入',
    text: String(r[QS.TEXT]).trim(),
    options: splitList_(r[QS.OPTIONS]),
    required: r[QS.REQUIRED] === true || /^(はい|○|〇|yes|true)$/i.test(String(r[QS.REQUIRED]).trim()),
  })).filter(q => q.eventId && q.id && q.text);
}
function readQuestions_() { return memo_('questions', readQuestionsRaw_).slice(); }

function questionsOf_(eventId) {
  return readQuestions_().filter(q => q.eventId === eventId).sort((a, b) => a.order - b.order);
}

// 画面から届いた質問の一覧を確かめて整える（質問IDは、既存の質問なら引き継ぐ）
function normalizeQuestions_(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_QUESTIONS) fail_(`質問は${MAX_QUESTIONS}問までです。`);
  const used = {};
  return list.map((q, i) => {
    const text = clean_(q && q.text, 100);
    const scope = String(q && q.scope || '');
    const type = String(q && q.type || '');
    if (!text) fail_(`${i + 1}問目の質問文を入れてください。`);
    if (Q_SCOPES.indexOf(scope) < 0) fail_(`${i + 1}問目の「誰が答えるか」を選んでください。`);
    if (Q_TYPES.indexOf(type) < 0) fail_(`${i + 1}問目の答え方を選んでください。`);
    const raw = Array.isArray(q.options) ? q.options : String(q.options || '').split(/\n|、|,/);
    const options = [];
    raw.map(o => clean_(o, 40)).filter(Boolean).forEach(o => { if (options.indexOf(o) < 0) options.push(o); });
    if (type !== '記入' && options.length < 2) fail_(`${i + 1}問目（${text}）の選択肢を2つ以上入れてください。`);
    if (options.length > 20) fail_(`${i + 1}問目の選択肢は20個までです。`);
    let id = /^q[A-Za-z0-9]{4,12}$/.test(String(q.id || '')) ? String(q.id) : '';
    if (!id || used[id]) { do { id = 'q' + randomCode_(6); } while (used[id]); }
    used[id] = true;
    return { id, text, scope, type, options: type === '記入' ? [] : options, required: !!q.required, order: i + 1 };
  });
}

// そのイベントの質問を入れ替える（ほかのイベントの行はそのまま）
function saveQuestions_(eventId, list) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SH.QUESTION) || ensureSheet_(ss, SH.QUESTION, QUESTION_HEADERS);
  const rows = dataRows_(sh, QUESTION_HEADERS.length);
  const keep = rows.filter(r => String(r[QS.EVENT]).trim() && String(r[QS.EVENT]).trim() !== eventId);
  const add = list.map(q => [eventId, q.id, q.order, q.scope, q.type, q.text, q.options.join('、'), q.required ? 'はい' : '']);
  const all = keep.concat(add);
  if (rows.length) sh.getRange(2, 1, rows.length, QUESTION_HEADERS.length).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, QUESTION_HEADERS.length).setValues(all);
  changed_();
}

// 回答を確かめて整える。返すのは { 質問ID: 文字 または 文字の配列 }
function checkAnswers_(qs, obj, who) {
  const src = obj && typeof obj === 'object' ? obj : {};
  const out = {};
  qs.forEach(q => {
    const v = src[q.id];
    let ans;
    if (q.type === '複数選ぶ') {
      ans = (Array.isArray(v) ? v : []).map(String).filter(x => q.options.indexOf(x) >= 0);
      ans = q.options.filter(o => ans.indexOf(o) >= 0); // 選択肢の順にそろえる
      if (q.required && !ans.length) fail_(`${who}「${q.text}」を1つ以上選んでください。`);
      if (ans.length) out[q.id] = ans;
    } else {
      ans = q.type === '記入' ? clean_(v, 200) : String(v == null ? '' : v);
      if (q.type === '1つ選ぶ' && ans && q.options.indexOf(ans) < 0) fail_(`${who}「${q.text}」の答えが選択肢にありません。`);
      if (q.required && !ans) fail_(`${who}「${q.text}」に答えてください。`);
      if (ans) out[q.id] = ans;
    }
  });
  return out;
}

// 人が読む形にする（例：「駐車場：使う／弁当：鮭、梅」）
function answersText_(qs, answers) {
  return qs.filter(q => answers[q.id] != null && answers[q.id] !== '')
    .map(q => `${q.text}：${Array.isArray(answers[q.id]) ? answers[q.id].join('、') : answers[q.id]}`)
    .join('／');
}

// そのイベントで必須の住所・電話番号が入っているか
function checkContact_(ev, input) {
  if (ev.requireAddress && !input.address) fail_('住所を入力してください。');
  if (ev.requirePhone && !input.phone) fail_('電話番号を入力してください。');
}

// 申込に回答を付ける。世帯の質問は setApp({answers, text}) に、1人ずつの質問は参加者ごとに付ける
function attachAnswers_(ev, input, req, setApp) {
  const qs = questionsOf_(ev.id);
  const appQs = qs.filter(q => q.scope === '世帯');
  const perQs = qs.filter(q => q.scope === '1人ずつ');
  const appAns = checkAnswers_(appQs, req.answers, '');
  setApp({ answers: appAns, text: answersText_(appQs, appAns) });
  const raw = Array.isArray(req.participants) ? req.participants : [];
  input.participants.forEach((p, i) => {
    p.answers = checkAnswers_(perQs, raw[i] && raw[i].answers, `${i + 1}人目（${p.name}）の`);
    p.answersText = answersText_(perQs, p.answers);
  });
}

// 今の質問に合わせて回答を読みやすい形にする（質問を消したり言い換えたりしても表示が合うように）
function answerTexts_(eventId) {
  const qs = questionsOf_(eventId);
  const appQs = qs.filter(q => q.scope === '世帯'), perQs = qs.filter(q => q.scope === '1人ずつ');
  return { app: a => answersText_(appQs, a.answers || {}), person: p => answersText_(perQs, p.answers || {}) };
}

// 参加者シートの1行
function personRow_(appId, ev, p, status) {
  return [appId, ev.id, ev.name, p.name, p.kind, status, p.answersText || '', JSON.stringify(p.answers || {})];
}

// 選ぶ形式の質問の集計（参加決定の分だけ）。例：['弁当：鮭 5・梅 3', '駐車場：使う 4・使わない 2']
function answerSummary_(ev, activeApps, persons) {
  const ids = {};
  activeApps.forEach(a => { ids[a.id] = true; });
  const people = persons.filter(p => ids[p.appId] && p.status !== PS_REMOVED);
  return questionsOf_(ev.id).filter(q => q.type !== '記入').map(q => {
    const counts = {};
    q.options.forEach(o => { counts[o] = 0; });
    const src = q.scope === '世帯' ? activeApps : people;
    src.forEach(x => {
      const v = x.answers[q.id];
      (Array.isArray(v) ? v : v ? [v] : []).forEach(o => { if (o in counts) counts[o] += 1; });
    });
    return `${q.text}：` + q.options.map(o => `${o} ${counts[o]}`).join('・') + (q.scope === '世帯' ? '（世帯）' : '（人）');
  });
}

function parseJson_(v) {
  try {
    const o = JSON.parse(String(v || '{}'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    return {};
  }
}

// 区分ごとの人数。text は「大人2人・小学生1人」のように0人の区分を省いた書き方
function kindCounts_(list) {
  const k = {};
  KINDS.concat(OLD_CHILD).forEach(x => { k[x] = 0; });
  list.forEach(p => { if (p.kind in k) k[p.kind] += 1; });
  const n = list.length;
  const text = KINDS.concat(OLD_CHILD).filter(x => k[x]).map(x => `${x}${k[x]}人`).join('・') || '0人';
  return { n, adult: k['大人'], child: n - k['大人'], k, text };
}

// 申込の行の人数・大人・子ども（合計）と、中学生・小学生・未就学児の内訳を書く
function writeCounts_(ap, row, list) {
  changed_();
  const c = kindCounts_(list);
  ap.getRange(row, AP.COUNT + 1, 1, 3).setValues([[c.n, c.adult, c.child]]);
  ap.getRange(row, AP.JHS + 1, 1, 3).setValues([[c.k['中学生'], c.k['小学生'], c.k['未就学児']]]);
  return c;
}

// その申込の参加者（変更で外れた人を除く）。シートの行順
function personsOf_(persons, app) {
  return persons.filter(p => p.appId === app.id && p.status !== PS_REMOVED);
}

// 申込と、その参加者の状態をまとめて変える
function setAppStatus_(app, status) {
  const persons = readPersons_();
  changed_();
  const now = new Date();
  const ap = sheet_(SH.APP);
  ap.getRange(app.row, AP.STATUS + 1).setValue(status);
  ap.getRange(app.row, AP.UPDATED + 1).setValue(now);
  const ps = sheet_(SH.PERSON);
  personsOf_(persons, app).forEach(p => {
    ps.getRange(p.row, PS.STATUS + 1).setValue(status);
  });
}

function getSettingsRaw_() {
  const map = {};
  dataRows_(sheet_(SH.CONF), 2).forEach(r => { map[String(r[0]).trim()] = r[1]; });
  const max = Number(map['1申込あたりの人数上限']);
  return {
    contact: String(map['問い合わせ先'] || '').trim(),
    maxPeople: Number.isFinite(max) && max > 0 ? Math.floor(max) : 10,
    waitlist: String(map['キャンセル待ち'] == null ? '受け付ける' : map['キャンセル待ち']).trim() !== '受け付けない',
    notifyStaff: String(map['担当者への新着通知']).trim() === 'する',
    timingLog: String(map['処理時間の記録'] == null ? 'する' : map['処理時間の記録']).trim() !== 'しない',
  };
}

/* ============================================================
 * 判定・共通処理
 * ============================================================ */
function findEvent_(eventId) {
  const ev = readEvents_().find(e => e.id === String(eventId || ''));
  if (!ev) fail_('イベントが見つかりません。画面を開き直してください。');
  return ev;
}

// 取り消されていない申込（参加決定またはキャンセル待ち）
function isLive_(a) {
  return a.status === AP_STATUS.ACTIVE || a.status === AP_STATUS.WAIT;
}

// 1つのイベントの集計
function eventStats_(apps, eventId) {
  const s = { apps: 0, people: 0, adult: 0, child: 0, waitApps: 0, waitPeople: 0 };
  apps.forEach(a => {
    if (a.eventId !== eventId) return;
    if (a.status === AP_STATUS.ACTIVE) {
      s.apps += 1; s.people += a.count; s.adult += a.adult; s.child += a.child;
    } else if (a.status === AP_STATUS.WAIT) {
      s.waitApps += 1; s.waitPeople += a.count;
    }
  });
  return s;
}

// キャンセル待ちの列（申し込んだ順）
function waitQueue_(apps, eventId) {
  return apps
    .filter(a => a.eventId === eventId && a.status === AP_STATUS.WAIT)
    .sort((a, b) => (a.createdMs - b.createdMs) || (a.row - b.row));
}

// 画面に出す受付の状態
function eventState_(ev, used, today) {
  if (ev.status === EV_STATUS.CANCELED) return '中止';
  if (ev.date && ev.date < today) return '終了';
  if (ev.status === EV_STATUS.CLOSED) return '締切';
  if (ev.deadline && today > ev.deadline) return '締切';
  if (ev.cap && used >= ev.cap) return '満員';
  if (ev.cap && ev.cap - used <= Math.max(3, Math.ceil(ev.cap * 0.1))) return '残りわずか';
  return '受付中';
}

// 'apply'＝そのまま申込できる / 'wait'＝キャンセル待ちのみ / null＝申し込めない
function applyMode_(ev, st, state, conf) {
  if (state === '受付中' || state === '残りわずか') {
    if (st.waitApps > 0) return conf.waitlist ? 'wait' : null;
    return 'apply';
  }
  if (state === '満員') return conf.waitlist ? 'wait' : null;
  return null;
}

function parseCapacity_(v) {
  const text = toHalfWidth_(String(v == null ? '' : v)).trim();
  if (text === '') return 0; // 制限なし
  const cap = Number(text);
  if (!(Number.isInteger(cap) && cap > 0)) fail_('定員は1以上の数字で入力してください（制限なしなら空欄）。');
  return cap;
}

function publicEvent_(ev) {
  return {
    id: ev.id, name: ev.name, date: ev.date, dateLabel: dateJa_(ev.date), time: ev.time,
    place: ev.place, detail: ev.detail, deadline: ev.deadline,
    deadlineLabel: ev.deadline ? dateJa_(ev.deadline) : '', capacity: ev.cap || null,
    dept: ev.dept,
    requireAddress: ev.requireAddress, requirePhone: ev.requirePhone,
    questions: questionsOf_(ev.id).map(q => ({
      id: q.id, text: q.text, scope: q.scope, type: q.type, options: q.options, required: q.required,
    })),
  };
}

/* ---------- 担当者と部の権限 ---------- */

// 担当者の情報。「部」シートにある部に1つ以上所属していなければ null
function getStaff_(userId, depts, staffList) {
  depts = depts || readDepts_();
  const s = (staffList || readStaff_()).find(x => x.userId === userId);
  if (!s) return null;
  const valid = s.depts.filter(d => depts.some(x => x.name === d));
  if (!valid.length) return null;
  return {
    userId, name: s.name, depts: valid,
    isAdmin: valid.some(d => depts.find(x => x.name === d).admin),
    allDepts: depts.map(d => d.name),
  };
}

// 画面に返す担当者の情報
function staffInfo_(staff) {
  if (!staff) return { isStaff: false, isAdmin: false, depts: [], assignable: [] };
  return { isStaff: true, isAdmin: staff.isAdmin, depts: staff.depts, assignable: assignableDepts_(staff) };
}

// イベント登録で選べる部（管理者はすべての部）
function assignableDepts_(staff) {
  return staff.isAdmin ? staff.allDepts : staff.depts;
}

// 管理者か、そのイベントの担当部の人なら扱える。担当部が空のイベントは管理者だけ
function canManage_(staff, ev) {
  return staff.isAdmin || (!!ev.dept && staff.depts.indexOf(ev.dept) >= 0);
}

function requireStaff_(userId) {
  const staff = getStaff_(userId);
  if (!staff) fail_('担当者として登録されていません。');
  return staff;
}

function requireManage_(staff, ev) {
  if (!canManage_(staff, ev)) fail_('このイベントは、担当部の担当者と管理者だけが扱えます。');
}

// そのイベントを扱える担当者（新着通知の宛先）
function staffForEvent_(ev) {
  const depts = readDepts_();
  const list = readStaff_();
  return list
    .map(s => getStaff_(s.userId, depts, list))
    .filter(s => s && canManage_(s, ev));
}

// 「教育部,成年部」「教育部、成年部」→ ['教育部', '成年部']
function splitList_(v) {
  return String(v == null ? '' : v).split(/[,、，\n]/).map(s => s.trim()).filter(Boolean);
}

// LINEのIDトークンを確かめて、ユーザーIDを返す。
// 確かめた結果は最長10分（トークンの期限まで）覚えておき、その間はLINEへの問い合わせを省く
function verifyIdToken_(idToken) {
  if (!idToken) fail_('LINEのログイン情報がありません。画面を閉じて開き直してください。');
  const cache = CacheService.getScriptCache();
  const key = 'idt:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(idToken), Utilities.Charset.UTF_8));
  const hit = cache.get(key);
  if (hit) return hit;
  const ids = String(prop_('LINE_CHANNEL_ID')).split(',').map(s => s.trim()).filter(Boolean);
  for (const id of ids) {
    const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'post',
      payload: { id_token: idToken, client_id: id },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() === 200) {
      const body = JSON.parse(res.getContentText());
      if (body.sub) {
        const ttl = Math.min(600, Math.floor(Number(body.exp || 0) - Date.now() / 1000) - 30);
        if (ttl > 10) cache.put(key, body.sub, ttl);
        return body.sub;
      }
    }
  }
  fail_('LINEのログインを確認できませんでした。画面を閉じて開き直してください。');
}

// 公式LINEから1人にメッセージを送る。成功なら true
function push_(to, text) {
  try {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + prop_('LINE_MESSAGING_TOKEN') },
      payload: JSON.stringify({ to, messages: [{ type: 'text', text: text.slice(0, 5000) }] }),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code !== 200) console.warn('LINE送信失敗 ' + code + ' ' + res.getContentText());
    return code === 200;
  } catch (err) {
    console.warn('LINE送信失敗 ' + err);
    return false;
  }
}

// 何人かにまとめて送る（LINEへの問い合わせを同時に行うので速い）。成功した数を返す
function pushAll_(messages) {
  const list = messages.filter(m => m.to);
  if (!list.length) return 0;
  const token = prop_('LINE_MESSAGING_TOKEN');
  try {
    const res = UrlFetchApp.fetchAll(list.map(m => ({
      url: 'https://api.line.me/v2/bot/message/push',
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ to: m.to, messages: [{ type: 'text', text: m.text.slice(0, 5000) }] }),
      muteHttpExceptions: true,
    })));
    let ok = 0;
    res.forEach(r => {
      if (r.getResponseCode() === 200) ok += 1;
      else console.warn('LINE送信失敗 ' + r.getResponseCode() + ' ' + r.getContentText());
    });
    return ok;
  } catch (err) {
    console.warn('LINE送信失敗 ' + err);
    return 0;
  }
}

function prop_(key) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) throw new Error(`スクリプト プロパティ ${key} が設定されていません。`);
  return v;
}

// 画面に見せるエラー。extra は返す JSON に加える項目
function fail_(message, extra) {
  const err = new Error(message);
  err.userMessage = message;
  err.extra = extra;
  throw err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

// Date／「2026/12/5」「2026-12-05」「２０２６／１２／５」→「2026-12-05」。読めなければ空文字
function normDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const m = toHalfWidth_(String(v == null ? '' : v)).trim().match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (!m) return '';
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// 「2026-12-05」→ シートに入れる日付（日本時間の0時）
function toDate_(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// 「2026-12-05」→「12月5日（土）」
function dateJa_(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const w = ['日', '月', '火', '水', '木', '金', '土'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}月${d}日（${w}）`;
}

function toHalfWidth_(s) {
  return String(s)
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[－ー―‐−]/g, '-')
    .replace(/／/g, '/');
}

function normalizePhone_(v) {
  return toHalfWidth_(String(v == null ? '' : v)).replace(/[\s()（）]/g, '');
}

// 前後の空白を取り、改行以外の制御文字を除き、長さを制限する
function clean_(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

// 行の長さを列数にそろえる（足りない分は空欄）
function padRow_(row, width) {
  return row.concat(Array(Math.max(0, width - row.length)).fill('')).slice(0, width);
}

function indexBy_(list, key) {
  const map = {};
  list.forEach(x => { map[x[key]] = x; });
  return map;
}

function newId_(prefix) {
  return prefix + Utilities.formatDate(new Date(), TZ, 'yyMMdd') + '-' + randomCode_(4);
}

function randomCode_(n) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
