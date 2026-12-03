/*** 医療機器DX台帳 ─ Web層 ************************************
 *  web.gs
 *  ルーティング・PW認証・クライアントから呼ぶAPI
 ****************************************************************/

const APP_NAME   = '医療機器DX台帳';
// 現場向けの画面（点検・担当者メニュー）の名前。タブ・ブックマーク・ホーム画面での名前になる
const MOBILE_NAME = '医療機器DXモバイル';
const TOKEN_DAYS = 30;

// ブラウザのタブに出すアイコン（⚡）。
// GASのウェブアプリは googleusercontent.com の iframe の中で動くので、
// HTMLに <link rel="icon"> を書いても効かない。
// 親フレームのアイコンを決められるのは setFaviconUrl() だけなので、ここで指定する。
// 画像は Cloudflare Workers 版の点検画面に置いてあるものを借りている。
// 別の場所に移したときは、スクリプトプロパティ FAVICON_URL に入れれば上書きできる。
const FAVICON_DEFAULT = 'https://mkdx-inspect.report-902.workers.dev/icon.png';

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

// 共通ナビを差し込むための include。現在ページ名を渡す
function include(name, params) {
  const t = HtmlService.createTemplateFromFile(name);
  if (params) for (const k in params) t[k] = params[k];
  return t.evaluate().getContent();
}

function appUrl_() {
  return ScriptApp.getService().getUrl();
}

// 点検画面のURL。メニューの「🔧 点検」やカルテの「点検画面で開く」の行き先。
//   スクリプトプロパティ USER_URL（Cloudflare Workers 版の点検画面）を使う。
//   空か http(s) で始まらないときは、GAS版の点検画面（このウェブアプリ）に戻す。
//   nav.html からはテンプレートの中で直接呼んでいる。
function inspectUrl_() {
  const u = prop_('USER_URL').trim();
  return /^https?:\/\//i.test(u) ? u : appUrl_();
}

/* ---------- ルーティング ---------- */

function doGet(e) {
  const p    = (e && e.parameter) ? e.parameter : {};
  const page = String(p.p || 'inspect');

  let file, title, now;
  if (page === 'admin')        { file = 'admin';    title = APP_NAME + ' 管理';     now = 'admin'; }
  else if (page === 'ledger')  { file = 'ledgers';  title = APP_NAME + ' 台帳';     now = 'ledger'; }
  else if (page === 'history') { file = 'historys'; title = APP_NAME + ' 履歴';     now = 'history'; }
  else if (page === 'qr')      { file = 'qr';       title = APP_NAME + ' QRラベル'; now = 'qr'; }
  else if (page === 'settings'){ file = 'settingui'; title = APP_NAME + ' 設定';    now = 'settings'; }
  else if (page === 'report')  { file = 'reports';  title = APP_NAME + ' 帳票';     now = 'report'; }
  else if (page === 'karte')   { file = 'kartes';   title = APP_NAME + ' カルテ';   now = 'karte'; }
  else if (page === 'staff')   { file = 'staffs';   title = MOBILE_NAME + '｜担当者メニュー'; now = 'staff'; }
  else                         { file = 'inspect';  title = MOBILE_NAME;            now = 'inspect'; }

  const t = HtmlService.createTemplateFromFile(file);
  // 未指定なら必ず空文字にする（"undefined" という文字列が渡らないように）
  t.initId  = (p.id  === undefined || p.id  === null) ? '' : String(p.id).trim();
  t.initHid = (p.hid === undefined || p.hid === null) ? '' : String(p.hid).trim();
  t.navUrl  = appUrl_();
  t.inspUrl = inspectUrl_();        // 点検画面（Cloudflare 版。USER_URL が無ければ GAS 版）
  t.navNow  = now;
  const out = t.evaluate()
    .setTitle(title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);

  // アイコンの指定で転んでも画面は開けるようにしておく
  try {
    const icon = prop_('FAVICON_URL') || FAVICON_DEFAULT;
    if (icon) out.setFaviconUrl(icon);
  } catch (err) {
    Logger.log('ファビコンを設定できませんでした: ' + err);
  }

  return out;
}

/* ---------- トークン ---------- */

function sign_(s) {
  const raw = Utilities.computeHmacSha256Signature(s, prop_('TOKEN_SECRET') || 'fallback');
  return Utilities.base64EncodeWebSafe(raw);
}

// 点検用パスワードの「目印」。パスワードそのものではなく、そこから作った短い値。
//   点検のトークンの署名に混ぜておくと、パスワードを変えた瞬間に
//   それまでのトークンが全部通らなくなる（＝現場は全員ログインし直し）。
//   Cloudflare 版の点検画面も、同じ目印で見分けている（cfapi.gs）
function inspectPwVer_() {
  const src = String(prop_('INSPECT_PW')).trim() + '|' + (prop_('TOKEN_SECRET') || 'fallback');
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, src, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 16);
}

// 署名する中身。点検のトークンだけ、パスワードの目印を混ぜる（トークンの形は変わらない）
function tokenSignBody_(scope, exp) {
  const body = scope + '.' + exp;
  return scope === 'inspect' ? body + '.' + inspectPwVer_() : body;
}

function issueToken_(scope) {
  const exp  = Date.now() + TOKEN_DAYS * 24 * 3600 * 1000;
  const body = scope + '.' + exp;
  return body + '.' + sign_(tokenSignBody_(scope, exp));
}

function checkToken_(token, scope) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3)            throw new Error('AUTH');
  if (parts[0] !== scope)            throw new Error('AUTH');
  if (sign_(tokenSignBody_(parts[0], parts[1])) !== parts[2]) throw new Error('AUTH');
  if (Number(parts[1]) < Date.now()) throw new Error('AUTH');
  return true;
}

// 点検画面（inspect）と管理画面（admin）のどちらでも通す
function checkTokenAny_(token) {
  try { checkToken_(token, 'inspect'); return 'inspect'; } catch (e) {}
  checkToken_(token, 'admin');
  return 'admin';
}

/* ---------- 認証API ---------- */

function verifyPassword(pw, scope) {
  const key = (scope === 'admin') ? 'ADMIN_PW' : 'INSPECT_PW';
  const ok  = String(pw || '').trim() === String(prop_(key)).trim();
  Utilities.sleep(400);                    // 総当たり対策のささやかな遅延
  if (!ok) return { ok: false };
  return { ok: true, token: issueToken_(scope === 'admin' ? 'admin' : 'inspect') };
}

function pingToken(token, scope) {
  try { checkToken_(token, scope || 'inspect'); return true; }
  catch (e) { return false; }
}

/* ---------- 点検画面API ---------- */

function apiGetContext(token, kanriNo) {
  checkToken_(token, 'inspect');
  const ctx = getInspectionContext(kanriNo);
  // 点検期限（due.gs）。出せなくても点検はできるように、失敗は null
  if (ctx && ctx.device) ctx.due = dueForDevice_(ctx.device.kanriNo || kanriNo);
  return ctx;
}

// 点検画面の「期限が近い機器」（部署点検だけ。due.gs）
function apiGetDueList(token, dept) {
  checkTokenAny_(token);
  return getDueList(dept);
}

function apiSubmitInspection(token, p) {
  checkToken_(token, 'inspect');
  return submitInspection(p);
}

function apiSubmitTrouble(token, p) {
  checkToken_(token, 'inspect');
  return submitTrouble(p);
}

function apiUpdateInspection(token, p) {
  checkToken_(token, 'inspect');
  return updateInspection(p);
}

function apiUpdateTrouble(token, p) {
  checkToken_(token, 'inspect');
  return updateTrouble(p);
}

// その他報告（ステータスは変えない）
function apiSubmitOther(token, p) {
  checkToken_(token, 'inspect');
  return submitOther(p);
}

function apiUpdateOther(token, p) {
  checkToken_(token, 'inspect');
  return updateOther(p);
}

/* ---------- QRラベル画面API（管理PW） ---------- */

function apiGetQrLabels(token) {
  checkToken_(token, 'admin');
  return getQrLabelData();
}

/* ---------- 帳票API（管理PW） ---------- */
// 中身は report.gs。読むだけで、何も書き込まない

function apiGetReportBase(token) {
  checkToken_(token, 'admin');
  return getReportBase();
}

function apiGetPlan(token, opt) {
  checkToken_(token, 'admin');
  return getMaintenancePlan(opt);
}

function apiGetRecords(token, opt) {
  checkToken_(token, 'admin');
  return getMaintenanceRecords(opt);
}

/* ---------- 設定API（管理PW） ---------- */
// 中身は settings.gs。変えてよいプロパティだけを扱う

function apiGetSettings(token) {
  checkToken_(token, 'admin');
  return getSettings();
}

function apiSaveSettings(token, p) {
  checkToken_(token, 'admin');
  return saveSettings(p);
}


function apiTestMail(token, userId) {
  checkToken_(token, 'admin');
  return settingsTestMail(userId);
}

// バックアップ（backup.gs）の状態・いますぐバックアップ・自動実行の付け外し
function apiBackup(token, act, userId) {
  checkToken_(token, 'admin');
  return settingsBackup(act, userId);
}

// 月次サマリー（summary.gs）の自動送信の付け外し・プレビュー・テスト送信
function apiSummary(token, act, userId) {
  checkToken_(token, 'admin');
  return settingsSummary(act, userId);
}

// 週1の点検期限のお知らせ（weekly.gs）の自動送信の付け外し・プレビュー・テスト送信
function apiWeekly(token, act, userId) {
  checkToken_(token, 'admin');
  return settingsWeekly(act, userId);
}

/* ---------- 担当者メニュー（staff.gs。担当者用PW か 管理PW） ---------- */

function apiStaffContext(token) {
  checkStaff_(token);
  return getStaffContext();
}

// 機器の導入（自動採番・銘板の写真・通知メール）
function apiStaffRegister(token, p) {
  checkStaff_(token);
  return staffRegisterDevice(p);
}

// 機器を探す（管理番号・機器名など。カルテの検索と同じ karte.gs の searchDevices）
function apiStaffSearch(token, q) {
  checkStaff_(token);
  return searchDevices(q);
}

// 1台ぶん（移設・廃棄の画面）
function apiStaffDevice(token, kanriNo) {
  checkStaff_(token);
  return staffGetDevice(kanriNo);
}

// コピーして導入：もとにする機器の中身
function apiStaffCopy(token, kanriNo) {
  checkStaff_(token);
  return staffCopySource(kanriNo);
}

// 移設
function apiStaffMove(token, p) {
  checkStaff_(token);
  return staffMove(p);
}

// 廃棄・紛失
function apiStaffDispose(token, p) {
  checkStaff_(token);
  return staffDispose(p);
}

/* ---------- 担当者メニューのマスタ設定（staffmaster.gs） ---------- */

function apiSmxContext(token) {
  checkStaff_(token);
  return smxContext();
}

// 機器区分・点検表・保管場所・メーカーの1件
function apiSmxSave(token, p) {
  checkStaff_(token);
  return smxSave(p);
}

function apiSmxItems(token, chkId) {
  checkStaff_(token);
  return smxItems(chkId);
}

function apiSmxSaveItems(token, p) {
  checkStaff_(token);
  return smxSaveItems(p);
}

function apiSmxCopyChk(token, p) {
  checkStaff_(token);
  return smxCopyChk(p);
}

// 機器の区分・周期
function apiSmxGetDevice(token, kanriNo) {
  checkStaff_(token);
  return smxGetDevice(kanriNo);
}

function apiSmxSaveDevice(token, p) {
  checkStaff_(token);
  return smxSaveDevice(p);
}

/* ---------- 機器のカルテ（karte.gs） ---------- */

// 検索窓の言葉で機器を探す（管理番号がぴったりなら exact に入る）
function apiSearchDevices(token, q) {
  checkToken_(token, 'admin');
  return searchDevices(q);
}

// 1台ぶんのカルテ
function apiGetKarte(token, kanriNo) {
  checkToken_(token, 'admin');
  return getDeviceKarte(kanriNo);
}

/* ---------- マスタ管理API（管理PW） ---------- */

function apiGetMaster(token, name) {
  checkToken_(token, 'admin');
  return getMasterContext(name);
}

function apiSaveMaster(token, p) {
  checkToken_(token, 'admin');
  return saveMaster(p);
}

function apiToggleActive(token, name, key, active) {
  checkToken_(token, 'admin');
  return toggleMasterActive(name, key, active);
}

/* ---------- 台帳ビューAPI（管理PW） ---------- */

// 台帳ビューを Excel で書き出す（ledgerxlsx.gs）
function apiExportLedger(token, p) {
  checkToken_(token, 'admin');
  return exportLedgerXlsx(p);
}

function apiGetLedger(token) {
  checkToken_(token, 'admin');
  // 期限切れ・7日以内・期限が近い の目印を足す（due.gs）
  return dueAugmentLedger_(getLedger());
}

/* ---------- 履歴API（管理PW） ---------- */

function apiGetHistory(token, opt) {
  checkToken_(token, 'admin');
  return getHistory(opt);
}

// 履歴を Excel で書き出す（historyxlsx.gs）。画面と同じ条件で、300件の制限なし
function apiExportHistory(token, opt) {
  checkToken_(token, 'admin');
  return exportHistoryXlsx(opt);
}

// 設定画面の「📥 ダウンロード」：マスタ一式・動作ログ・台帳まるごと（masterxlsx.gs）
function apiExportData(token, opt) {
  checkToken_(token, 'admin');
  return exportDataXlsx(opt);
}

function apiGetHistoryDetail(token, hid) {
  checkToken_(token, 'admin');
  return getHistoryDetail(hid);
}

function apiAdminUpdateInspection(token, p) {
  checkToken_(token, 'admin');
  return updateInspection(p);
}

function apiAdminUpdateTrouble(token, p) {
  checkToken_(token, 'admin');
  return updateTrouble(p);
}

/* ---------- アクション登録API（管理PW） ---------- */

function apiGetActionContext(token) {
  checkToken_(token, 'admin');
  return getActionContext();
}

function apiFindDevice(token, kanriNo) {
  checkToken_(token, 'admin');
  return findDeviceForAction(kanriNo);
}

function apiSubmitAction(token, p) {
  checkToken_(token, 'admin');
  return submitAction(p);
}

/* ---------- ファイルBOXAPI ---------- */

// 見る・足すは現場でもできる。消す・名前を変えるのは管理者だけ
function apiListFiles(token, kanriNo) {
  checkTokenAny_(token);
  return listFiles(kanriNo);
}

function apiGetFile(token, fileId) {
  checkTokenAny_(token);
  return getFileData(fileId);
}

function apiUploadFile(token, p) {
  checkTokenAny_(token);
  return uploadFile(p);
}

// 書類ボックスの写真のサムネイル（preview.gs）。見るのは現場でもできる
function apiGetFilePreviews(token, ids) {
  checkTokenAny_(token);
  return getFilePreviews(ids);
}

function apiDeleteFile(token, fileId) {
  checkToken_(token, 'admin');
  return deleteFile(fileId);
}

function apiRenameFile(token, fileId, kind, name) {
  checkToken_(token, 'admin');
  return renameFile(fileId, kind, name);
}

function apiPrepareFolders(token, limit) {
  checkToken_(token, 'admin');
  return fbPrepareFolders(limit);
}

/* ---------- サムネイルAPI ---------- */

// 見るのは現場でもできる（点検画面で機器写真を出すため）
function apiGetThumb(token, kanriNo) {
  checkTokenAny_(token);
  return getThumb(kanriNo);
}

// 機器マスタの一覧で、画面に出た行の分だけまとめて取る
function apiGetThumbs(token, list) {
  checkTokenAny_(token);
  return getThumbs(list);
}

// 貼る・外すは管理者だけ
function apiSetThumb(token, p) {
  checkToken_(token, 'admin');
  return setThumb(p);
}

function apiClearThumb(token, kanriNo) {
  checkToken_(token, 'admin');
  return clearThumb(kanriNo);
}
