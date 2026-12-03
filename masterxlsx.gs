/*** 医療機器DX台帳 ─ マスタ・動作ログ・台帳まるごとを Excel（xlsx）で書き出す ******
 *  masterxlsx.gs
 *
 *  設定画面の「📥 ダウンロード」から呼ばれます。3種類あります。
 *
 *    masters … マスタ9種類（機器・ユーザー・部署・保管場所・メーカー・機器区分・点検表・点検項目・アクション）
 *              を1つの xlsx に、1マスタ＝1シートで。無効の行も全部入れる。最後に「出力情報」シート
 *    log     … 動作ログ（__LOG シート）。新しい順
 *    all     … 台帳のスプレッドシートまるごと（全シート。月1のバックアップの xlsx と同じもの）
 *
 *  masters と log の作り方は、台帳ビュー・履歴の書き出しと同じです。
 *    使い捨てのスプレッドシートに「値」を書く → Google の書き出しで xlsx にする → 使い捨てはゴミ箱へ
 *  値で写すので、数式の入った列も「見えている値」のまま入ります。
 *  文字の列は文字のまま（管理番号・製造番号の先頭の0などが消えないように）、日付は日付で入れます。
 *
 *  ⚠️ 台帳のスプレッドシートには何も書き込みません。
 *
 *  使っているもの（ほかのファイルにある）
 *    MASTERS / MASTER_ORDER … master.gs（どのシートがどのマスタか）
 *    SHEET … データ層
 **********************************************************************/

const MXX_TMP_PREFIX = '__マスタ書き出し_';   // 使い捨てファイルの名前の頭（残ってしまったら消してよい）
const MXX_LOG_MAX    = 20000;                 // 動作ログは新しいものからこの行数まで
const MXX_MIME       = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * @param {Object} opt  { kind: 'masters' | 'log' | 'all' }
 * @return {{name: string, mime: string, data: string, note: string}}
 */
function exportDataXlsx(opt) {
  const kind = String((opt && opt.kind) || 'masters');
  const day = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmm');

  if (kind === 'all') {
    // 台帳まるごと：本物のスプレッドシートをそのまま xlsx にする（書き込みはしない）
    const ss = SpreadsheetApp.getActive();
    const bytes = mxxFetchXlsx_(ss.getId());
    return { name: '医療機器DX台帳_まるごと_' + day + '.xlsx', mime: MXX_MIME,
             data: Utilities.base64Encode(bytes), note: 'シート ' + ss.getSheets().length + ' 枚' };
  }

  const src = SpreadsheetApp.getActive();
  const tmp = SpreadsheetApp.create(MXX_TMP_PREFIX + day);
  const id = tmp.getId();
  try {
    const blank = tmp.getSheets()[0];
    blank.setName('__空_' + day);
    const done = [];

    if (kind === 'log') {
      const sh = src.getSheetByName('__LOG');
      if (!sh) throw new Error('__LOG シートがありません');
      const n = mxxCopyValues_(sh, tmp.insertSheet('動作ログ'), { newestFirst: true, max: MXX_LOG_MAX });
      done.push('動作ログ ' + n + ' 行');
    } else {
      MASTER_ORDER.forEach(function (k) {
        const m = MASTERS[k];
        if (!m) return;
        const sh = src.getSheetByName(m.sheet);
        if (!sh) return;
        const n = mxxCopyValues_(sh, tmp.insertSheet(mxxSheetName_(m.label + 'マスタ')), {});
        done.push(m.label + ' ' + n + ' 行');
      });
      if (!done.length) throw new Error('書き出すマスタがありません');
    }

    // 出力情報
    const info = tmp.insertSheet('出力情報');
    const lines = [
      ['出力日時', Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm')],
      ['元の台帳', src.getName()],
      ['中身', kind === 'log' ? '動作ログ（__LOG）。新しい順' : 'マスタ一式（無効の行も含む）']
    ].concat(done.map(function (d, i) { return [i ? '' : 'シート', d]; }));
    info.getRange(1, 1, lines.length, 2).setNumberFormat('@').setValues(lines);
    info.getRange(1, 1, lines.length, 1).setFontWeight('bold');
    info.setColumnWidth(1, 110); info.setColumnWidth(2, 420);

    tmp.deleteSheet(blank);
    tmp.setActiveSheet(tmp.getSheets()[0]);
    SpreadsheetApp.flush();

    const bytes = mxxFetchXlsx_(id);
    return {
      name: (kind === 'log' ? '医療機器DX台帳_動作ログ_' : '医療機器DX台帳_マスタ一式_') + day + '.xlsx',
      mime: MXX_MIME,
      data: Utilities.base64Encode(bytes),
      note: done.join('、')
    };
  } finally {
    try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 消せなくても書き出しは済んでいる */ }
  }
}

// Google の書き出しで xlsx のバイト列にする
function mxxFetchXlsx_(id) {
  const res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + id + '/export?format=xlsx', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const h = res.getHeaders();
  const type = String(h['Content-Type'] || h['content-type'] || '');
  if (code !== 200) throw new Error('Excel に書き出せませんでした（HTTP ' + code + '）');
  if (type.indexOf('text/html') >= 0) throw new Error('Excel の代わりにHTMLが返ってきました。権限を承認し直してください');
  return res.getBlob().getBytes();
}

// シートの名前に使えない文字を外す（31文字まで）
function mxxSheetName_(s) {
  return String(s).replace(/[\\\/\?\*\[\]:]/g, '・').slice(0, 31);
}

/**
 * 見えている値をそのまま写す。見出しの色・固定・フィルタ・列幅も付ける
 *   opt.newestFirst … 2行目以降を逆順に（ログ用）
 *   opt.max         … 写す行の上限（見出しを除く）
 * @return {number} 写した行数（見出しを除く）
 */
function mxxCopyValues_(from, to, opt) {
  opt = opt || {};
  const lr = from.getLastRow(), lc = from.getLastColumn();
  if (!lr || !lc) { to.getRange(1, 1).setValue('（空）'); return 0; }

  const vals = from.getRange(1, 1, lr, lc).getValues();
  const head = vals[0].map(function (v) { return String(v); });
  let body = vals.slice(1).filter(function (r) {
    return r.some(function (v) { return v !== '' && v !== null; });
  });
  if (opt.newestFirst) body.reverse();
  if (opt.max && body.length > opt.max) body = body.slice(0, opt.max);

  // 見出しの無い列（__LOG の4列目など）にも名前を付けておく
  for (let c = 0; c < lc; c++) if (!head[c]) head[c] = '列' + (c + 1);

  to.getRange(1, 1, 1, lc).setValues([head])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#14486e')
    .setVerticalAlignment('middle');

  if (body.length) {
    const fmts = body.map(function (r) {
      return r.map(function (v) {
        if (v instanceof Date) {
          return (v.getHours() || v.getMinutes() || v.getSeconds()) ? 'yyyy/mm/dd hh:mm' : 'yyyy/mm/dd';
        }
        if (typeof v === 'number' || typeof v === 'boolean') return '0.###############';
        return '@';
      });
    });
    const rg = to.getRange(2, 1, body.length, lc);
    rg.setNumberFormats(fmts);
    rg.setValues(body);
  }

  to.setFrozenRows(1);
  to.getRange(1, 1, body.length + 1, lc).createFilter();
  for (let c = 1; c <= lc; c++) {
    to.autoResizeColumn(c);
    const w = to.getColumnWidth(c);
    to.setColumnWidth(c, Math.min(Math.max(w + 16, 60), 360));
  }
  return body.length;
}
