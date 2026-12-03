/*** 医療機器DX台帳 ─ 管理番号の自動採番 ************************************
 *  numbering.gs
 *
 *  管理番号を「A＋4桁の連番」で自動で振ります。
 *
 *    ・A5001 から始める（それより小さい番号は、今までの手作業の番号）
 *    ・今まで使ったことのある番号は飛ばす（機器マスタと医療機器履歴の両方を見る）
 *    ・廃棄した機器の番号も使わない（欠番のまま）
 *    ・次に振る番号はスクリプトプロパティ NUM_NEXT に覚えておく
 *    ・A9999 まで使い切ったら止める（そのときは頭の文字を B に変える相談を）
 *
 *  あわせて、仮番号（TMP0001〜）の機器に正式な番号を振り直す関数もここにあります。
 *    renumberTmpPreview … 何を何に変えるかをログに出すだけ（何も変えない）
 *    renumberTmpRun     … 実際に振り直す（最初にバックアップを取る）
 *
 *  使っているもの（ほかのファイルにある）
 *    getTable / updateRow / withLock / SHEET … データ層
 *    fbRoot_ … filebox.gs（書類フォルダの名前も新しい番号に変える）
 *    backupNow … backup.gs（振り直しの前にコピーを1つ取る）
 **********************************************************************/

const NUM_PREFIX  = 'A';
const NUM_DIGITS  = 4;
const NUM_START   = 5001;
const NUM_MAX     = 9999;
const NUM_PROP    = 'NUM_NEXT';          // 次に振る番号（数字だけ）
const NUM_TMP_RE  = /^TMP\d+$/i;          // 仮番号
const NUM_MAP_SHEET = '__番号変更';       // 振り直しの記録（旧番号 → 新番号）

function numFmt_(n) {
  return NUM_PREFIX + String(n).padStart(NUM_DIGITS, '0');
}

// いままでに使ったことのある管理番号（大文字で）
function numUsed_() {
  const used = {};
  [SHEET.DEV, SHEET.HIS].forEach(function (name) {
    getTable(name, { fresh: true }).rows.forEach(function (r) {
      const k = String(r['管理番号'] || '').trim().toUpperCase();
      if (k) used[k] = 1;
    });
  });
  return used;
}

function numStartFrom_() {
  const p = Number(PropertiesService.getScriptProperties().getProperty(NUM_PROP));
  return (isFinite(p) && p >= NUM_START) ? Math.floor(p) : NUM_START;
}

/**
 * 次の管理番号を1つ振る。
 * ⚠️ 必ず withLock の中から呼ぶこと（2人が同時に登録しても同じ番号にならないように）
 * @param {Object=} used  numUsed_() の結果（まとめて振るときに使い回す）
 */
function nextKanriNo_(used) {
  used = used || numUsed_();
  let n = numStartFrom_();
  while (n <= NUM_MAX && used[numFmt_(n)]) n++;
  if (n > NUM_MAX) {
    throw new Error('管理番号を ' + numFmt_(NUM_MAX) + ' まで使い切りました。頭の文字を変える必要があります（情報システム課へ）');
  }
  const no = numFmt_(n);
  used[no] = 1;
  PropertiesService.getScriptProperties().setProperty(NUM_PROP, String(n + 1));
  return no;
}

// 次に振られる番号を見るだけ（振らない）
function peekKanriNo() {
  const used = numUsed_();
  let n = numStartFrom_();
  while (n <= NUM_MAX && used[numFmt_(n)]) n++;
  const msg = n > NUM_MAX ? '⚠️ 使い切っています' : '次に振る管理番号：' + numFmt_(n);
  Logger.log(msg);
  return n > NUM_MAX ? '' : numFmt_(n);
}

/* =============================================================
 *  仮番号（TMP〜）の振り直し
 * ============================================================= */

// 振り直しの計画を作る（何も変えない）
function numTmpPlan_() {
  const devs = getTable(SHEET.DEV, { fresh: true }).rows
    .filter(function (r) { return NUM_TMP_RE.test(String(r['管理番号'] || '').trim()); });
  devs.sort(function (a, b) {
    const na = Number(String(a['管理番号']).replace(/\D/g, ''));
    const nb = Number(String(b['管理番号']).replace(/\D/g, ''));
    return na - nb;
  });

  // 計画の段階では NUM_NEXT を進めないように、手元で数える
  const used = numUsed_();
  let n = numStartFrom_();
  const plan = devs.map(function (d) {
    while (n <= NUM_MAX && used[numFmt_(n)]) n++;
    if (n > NUM_MAX) throw new Error('番号が足りません');
    const no = numFmt_(n);
    used[no] = 1;
    n++;
    return {
      from: String(d['管理番号']).trim(), to: no,
      name: String(d['機器名'] || ''), dept: String(d['部署名'] || ''),
      memo: String(d['備考'] || ''), box: String(d['ファイルBOXID'] || '').trim()
    };
  });

  const his = {};
  getTable(SHEET.HIS, { fresh: true }).rows.forEach(function (h) {
    const k = String(h['管理番号'] || '').trim();
    if (NUM_TMP_RE.test(k)) his[k] = (his[k] || 0) + 1;
  });
  return { plan: plan, his: his, next: n };
}

/** 何を何に変えるかをログに出すだけ。何も変えません */
function renumberTmpPreview() {
  const p = numTmpPlan_();
  if (!p.plan.length) { Logger.log('仮番号（TMP〜）の機器はありません'); return; }
  const hisN = Object.keys(p.his).reduce(function (s, k) { return s + p.his[k]; }, 0);
  const lines = p.plan.map(function (x) {
    return x.from + ' → ' + x.to + '　' + x.name + '（' + x.dept + '）'
      + (p.his[x.from] ? '　履歴 ' + p.his[x.from] + ' 件' : '');
  });
  Logger.log('🔢 仮番号の機器 ' + p.plan.length + ' 台を振り直します（履歴 ' + hisN + ' 件も書き換え）\n'
    + '   ' + p.plan[0].to + ' 〜 ' + p.plan[p.plan.length - 1].to + '\n\n' + lines.join('\n')
    + '\n\n✅ よければ renumberTmpRun を実行してください（最初にバックアップを1つ取ります）');
}

/**
 * 仮番号の機器に正式な番号を振り直す。
 *   1. バックアップを1つ取る（失敗したら何もしない）
 *   2. 機器マスタの管理番号を書き換え、備考に「旧番号 TMP0001」を足す
 *   3. 医療機器履歴の管理番号を書き換え
 *   4. 書類フォルダの名前を新しい番号に
 *   5. シート「__番号変更」に 旧番号 → 新番号 を残す
 * 何度実行しても大丈夫（2回目以降は仮番号の機器が残っていなければ何もしない）
 */
function renumberTmpRun() {
  const pre = numTmpPlan_();
  if (!pre.plan.length) { Logger.log('仮番号（TMP〜）の機器はありません。何もしませんでした'); return; }

  // 1. バックアップ
  if (typeof backupNow === 'function') {
    try { backupNow(); }
    catch (e) { throw new Error('バックアップが取れなかったので、振り直しを止めました：' + e.message); }
  }

  const ss = SpreadsheetApp.getActive();
  const result = withLock(function () {
    // ロックの中で計画を作り直す（その間に登録があってもぶつからないように）
    const p = numTmpPlan_();
    const map = {};
    p.plan.forEach(function (x) { map[x.from.toUpperCase()] = x; });

    // 2. 機器マスタ
    const devN = numRewrite_(ss.getSheetByName(SHEET.DEV), map, true);
    // 3. 医療機器履歴
    const hisN = numRewrite_(ss.getSheetByName(SHEET.HIS), map, false);
    SpreadsheetApp.flush();

    // 次に振る番号を進める
    PropertiesService.getScriptProperties().setProperty(NUM_PROP, String(p.next));

    // データ層の覚え（キャッシュ）を捨てさせるため、変わった行を1つずつ「同じ値で」書き直す
    try {
      const first = p.plan[0];
      const d = getTable(SHEET.DEV, { fresh: true }).rows.filter(function (r) { return String(r['管理番号']) === first.to; })[0];
      if (d) updateRow(SHEET.DEV, '管理番号', first.to, { '備考': d['備考'] });
      const h = getTable(SHEET.HIS, { fresh: true }).rows.filter(function (r) { return String(r['管理番号']) === first.to; })[0];
      if (h) updateRow(SHEET.HIS, '履歴ID', String(h['履歴ID']), { '管理番号': first.to });
    } catch (e) { /* 覚えは時間が経てば消える */ }

    return { plan: p.plan, devN: devN, hisN: hisN };
  });

  // 4. 書類フォルダの名前（ロックの外。失敗しても番号の振り直しは済んでいる）
  let folders = 0;
  const ngFolders = [];
  result.plan.forEach(function (x) {
    try {
      let f = null;
      if (x.box) { try { f = DriveApp.getFolderById(x.box); } catch (e) { f = null; } }
      if (!f && typeof fbRoot_ === 'function') {
        const it = fbRoot_().getFoldersByName(x.from);
        f = it.hasNext() ? it.next() : null;
      }
      if (f && !f.isTrashed()) {
        f.setName(x.to);
        f.setDescription(x.to + ' ' + x.name + '（旧番号 ' + x.from + '）');
        folders++;
      }
    } catch (e) { ngFolders.push(x.from); }
  });

  // 5. 記録
  numLogMap_(result.plan);

  const msg = '✅ 仮番号の機器 ' + result.devN + ' 台を ' + result.plan[0].to + ' 〜 ' + result.plan[result.plan.length - 1].to
    + ' に振り直しました。履歴 ' + result.hisN + ' 件、書類フォルダ ' + folders + ' 個も新しい番号にしました。'
    + (ngFolders.length ? '\n⚠️ フォルダの名前を変えられなかったもの：' + ngFolders.join(', ') : '')
    + '\n📝 旧番号 → 新番号 はシート「' + NUM_MAP_SHEET + '」と、各機器の備考に残っています。'
    + '\n🏷 仮番号のQRラベルを貼っている機器は、新しい番号で刷り直してください。';
  Logger.log(msg);
  try {
    const sh = ss.getSheetByName('__LOG');
    if (sh) sh.appendRow([new Date(), 'NUMBER', 'ok', msg]);
  } catch (e) { /* 気にしない */ }
  return msg;
}

// シートの「管理番号」列だけを書き換える（機器マスタなら備考にも旧番号を足す）
function numRewrite_(sh, map, withMemo) {
  if (!sh) throw new Error('シートが見つかりません');
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return 0;
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const cNo = head.indexOf('管理番号');
  if (cNo < 0) throw new Error(sh.getName() + ' に「管理番号」の列がありません');
  const cMemo = withMemo ? head.indexOf('備考') : -1;

  const noRg = sh.getRange(2, cNo + 1, lastRow - 1, 1);
  const nos = noRg.getValues();
  const memoRg = cMemo >= 0 ? sh.getRange(2, cMemo + 1, lastRow - 1, 1) : null;
  const memos = memoRg ? memoRg.getValues() : null;

  let n = 0;
  for (let i = 0; i < nos.length; i++) {
    const k = String(nos[i][0] || '').trim().toUpperCase();
    const x = map[k];
    if (!x) continue;
    nos[i][0] = x.to;
    if (memos) {
      const m = String(memos[i][0] || '');
      const add = '旧番号 ' + x.from;
      if (m.indexOf(add) < 0) memos[i][0] = m ? m + ' / ' + add : add;
    }
    n++;
  }
  if (n) {
    noRg.setNumberFormat('@').setValues(nos);
    if (memoRg) memoRg.setValues(memos);
  }
  return n;
}

function numLogMap_(plan) {
  try {
    const ss = SpreadsheetApp.getActive();
    let sh = ss.getSheetByName(NUM_MAP_SHEET);
    if (!sh) {
      sh = ss.insertSheet(NUM_MAP_SHEET);
      sh.getRange(1, 1, 1, 5).setValues([['日時', '旧番号', '新番号', '機器名', '部署名']]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    const now = new Date();
    const rows = plan.map(function (x) { return [now, x.from, x.to, x.name, x.dept]; });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 5).setValues(rows);
  } catch (e) { Logger.log('記録シートに書けませんでした：' + e.message); }
}
