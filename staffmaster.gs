/*** 医療機器DX台帳 ─ 担当者メニューのマスタ設定 ******************************
 *  staffmaster.gs
 *
 *  担当者メニュー（?p=staff）の「⚙️ マスタ設定」のサーバー側です。部署の担当者がスマホで触れるのは次の5つ。
 *
 *    🩺 機器の区分・周期   機器区分を決める（導入で「わからない」にした機器など）
 *                          点検周期をこの機器だけ上書きする（メーカーが機種ごとに決めた周期）
 *    🗂 機器区分           追加・名前・特定保守・使う点検表・周期・有効／無効
 *    📋 点検表と点検項目   点検表の名前・点検区分・有効／無効、項目の追加・並べ替え・名前・入力形式・必須
 *                          新しい点検表は「近い点検表を複製して直す」のが基本
 *    📍 保管場所           追加・名前・拠点・有効／無効
 *    🏭 メーカー           追加・名前・電話番号・担当者・有効／無効
 *
 *  書き込みは今までのマスタ管理と同じ saveMaster（master.gs）を通す。入力チェックも同じ。
 *  変えたら、管理者と本人（控え）にメールで知らせる（staff.gs の stfSend_）。
 *
 *  守っていること
 *    ・点検結果で使われた点検項目は消せない（過去の記録の項目名が消えるため）。名前や必須は変えられる
 *    ・機器が使っている機器区分・保管場所を無効にするときは、台数を見せて確かめる（画面側）
 *    ・機器区分・点検表を作る前に、同じような名前のものが無いか探させる（画面側）
 *
 *  はじめにやること（1回だけ）
 *    staffMasterSetup を実行する（機器マスタに「部署点検周期(上書き)」「業者点検周期(上書き)」の列を足す）
 *
 *  使っているもの（ほかのファイルにある）
 *    getTable / findRow / updateRow / appendRows / deleteRowsWhere / withLock / SHEET / ACTIVE … データ層
 *    MASTERS / saveMaster / syncChkCat_ … master.gs     updateDevice / refreshAllFv … app.gs
 *    stfUser_ / stfSend_ / stfLog_ / stfStr_ … staff.gs    DUE_OV_DEPT / DUE_OV_MAKER / dueCycle_ … due.gs
 **********************************************************************/

const SMX_EDITABLE = ['cat', 'chk', 'loc', 'maker'];       // 担当者が触れるマスタ
const SMX_ITEM_TYPES = ['○×', '数値', '日付', '文字'];
const SMX_CYCLE_MAX = 120;                                 // 周期（月）の上限

/* =============================================================
 *  画面に渡すもの
 * ============================================================= */

function smxContext() {
  const s = stfStr_;
  const on = function (r) { return s(r['有効']) === ACTIVE; };

  // 機器の台数（無効にするときの確認と、一覧に出す）
  const devCat = {}, devLoc = {}, devMkr = {};
  getTable(SHEET.DEV, { fresh: true }).rows.forEach(function (d) {
    if (['廃棄', '紛失'].indexOf(s(d['ステータス'])) >= 0) return;
    const c = s(d['機器区分ID']), l = s(d['保管場所ID']), m = s(d['メーカーID']);
    if (c) devCat[c] = (devCat[c] || 0) + 1;
    if (l) devLoc[l] = (devLoc[l] || 0) + 1;
    if (m) devMkr[m] = (devMkr[m] || 0) + 1;
  });

  const itemN = {};
  getTable(SHEET.ITM, { fresh: true }).rows.forEach(function (r) {
    const k = s(r['点検表ID']);
    if (k) itemN[k] = (itemN[k] || 0) + 1;
  });

  const cats = getTable(SHEET.CAT, { fresh: true }).rows.map(function (r) {
    const id = s(r['機器区分ID']);
    return { id: id, name: s(r['機器区分名']), tokutei: s(r['特定保守管理医療機器']) === ACTIVE,
             chkId: s(r['点検表ID']), chkName: s(r['点検表名']),
             dept: s(r['部署点検周期(月)']), maker: s(r['業者点検周期(月)']),
             memo: s(r['備考']), active: on(r), devs: devCat[id] || 0 };
  });
  const usedBy = {};
  cats.forEach(function (c) { if (c.chkId) (usedBy[c.chkId] = usedBy[c.chkId] || []).push(c.name); });

  const chks = getTable(SHEET.CHK, { fresh: true }).rows.map(function (r) {
    const id = s(r['点検表ID']);
    return { id: id, name: s(r['点検表名']), kind: s(r['点検区分']), memo: s(r['備考']), active: on(r),
             items: itemN[id] || 0, usedBy: usedBy[id] || [] };
  });
  const depts = getTable(SHEET.DEPT, { fresh: true }).rows.filter(on).map(function (r) {
    return { id: s(r['部署ID']), name: s(r['部署名']) };
  });
  const locs = getTable(SHEET.LOC, { fresh: true }).rows.map(function (r) {
    const id = s(r['保管場所ID']);
    return { id: id, name: s(r['保管場所名']), deptId: s(r['部署ID']), dept: s(r['部署名']), site: s(r['拠点']),
             memo: s(r['備考']), active: on(r), devs: devLoc[id] || 0 };
  });
  const makers = getTable(SHEET.MKR, { fresh: true }).rows.map(function (r) {
    const id = s(r['メーカーID']);
    return { id: id, name: s(r['メーカー名']), tel: s(r['電話番号']), person: s(r['担当者']),
             memo: s(r['備考']), active: on(r), devs: devMkr[id] || 0 };
  });
  const sites = [];
  locs.forEach(function (l) { if (l.site && sites.indexOf(l.site) < 0) sites.push(l.site); });

  const byName = function (a, b) { return a.name.localeCompare(b.name, 'ja'); };
  [cats, chks, locs, makers, depts].forEach(function (a) { a.sort(byName); });
  sites.sort();

  let hasOv = false;
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.DEV);
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    hasOv = head.indexOf(DUE_OV_DEPT) >= 0 && head.indexOf(DUE_OV_MAKER) >= 0;
  } catch (e) { hasOv = false; }

  return { cats: cats, chks: chks, depts: depts, locs: locs, makers: makers, sites: sites,
           itemTypes: SMX_ITEM_TYPES, hasOv: hasOv, cycleMax: SMX_CYCLE_MAX };
}

/* =============================================================
 *  1件の保存（機器区分・点検表・保管場所・メーカー）
 *    p = { userId, name:'cat'|'chk'|'loc'|'maker', key:''(新規)|ID, values:{列名:値} }
 *    saveMaster は「渡されなかった列を空にする」ので、今の値と混ぜてから渡す
 * ============================================================= */

function smxSave(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  if (SMX_EDITABLE.indexOf(p.name) < 0) throw new Error('この画面からは変えられないマスタです：' + p.name);
  const m = MASTERS[p.name];
  const key = stfStr_(p.key);
  const before = key ? findRow(m.sheet, m.key, key, { fresh: true }) : null;
  if (key && !before) throw new Error(m.label + 'が見つかりません：' + key);

  const v = p.values || {};
  // 周期は 1〜120 の整数か空
  ['部署点検周期(月)', '業者点検周期(月)'].forEach(function (c) {
    if (!Object.prototype.hasOwnProperty.call(v, c)) return;
    v[c] = smxCycle_(v[c], c);
  });
  // 名前の重複（同じ名前の有効なものが既にある）
  const nameCol = { cat: '機器区分名', chk: '点検表名', loc: '保管場所名', maker: 'メーカー名' }[p.name];
  if (Object.prototype.hasOwnProperty.call(v, nameCol)) {
    const nm = smxNorm_(v[nameCol]);
    if (!nm) throw new Error(nameCol + 'を入れてください');
    const dup = getTable(m.sheet, { fresh: true }).rows.filter(function (r) {
      if (stfStr_(r[m.key]) === key) return false;
      if (smxNorm_(r[nameCol]) !== nm) return false;
      // 保管場所は部署が違えば同じ名前でもよい
      if (p.name === 'loc') return stfStr_(r['部署ID']) === stfStr_(v['部署ID'] !== undefined ? v['部署ID'] : (before || {})['部署ID']);
      return true;
    })[0];
    if (dup) throw new Error('同じ名前の' + m.label + 'が既にあります：' + stfStr_(dup[nameCol]) + '（' + stfStr_(dup[m.key]) + '）');
  }

  const merged = smxMerge_(m, before, v);
  const r = saveMaster({ name: p.name, key: key || null, values: merged });
  const after = findRow(m.sheet, m.key, String(r.key), { fresh: true }) || {};

  // 知らせる
  const diff = smxDiff_(m, before, after);
  const title = stfStr_(after[nameCol]);
  if (!before || diff.length) {
    const L = [(before ? '✏️ ' : '🆕 ') + m.icon + ' ' + m.label + 'を' + (before ? '変更' : '追加') + 'しました（担当者メニュー）', '',
               m.icon + ' ' + title + '（' + String(r.key) + '）'];
    if (before) { L.push(''); diff.forEach(function (d) { L.push('・' + d); }); }
    else {
      m.fields.forEach(function (f) {
        if (f.pk || f.type === 'fv' || f.type === 'ro' || f.type === 'order') return;
        const x = smxShow_(f, after[f.col]);
        if (x) L.push('・' + f.col + '：' + x);
      });
    }
    L.push('', '🙋 変更した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
           '🕘 日時　　　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
    const mail = stfSend_(u, '【マスタの' + (before ? '変更' : '追加') + '】' + m.label + '：' + title, L, '',
                          '（この内容で登録しました。控えとしてお送りしています）');
    stfLog_('ok', '⚙️ ' + m.label + (before ? '変更 ' : '追加 ') + title + '（' + r.key + '）'
      + (diff.length ? '　' + diff.join(' / ') : '') + '　by ' + stfStr_(u['ユーザー名']) + '　メール ' + mail.ok.length + '人');
    return { key: String(r.key), isNew: !before, diff: diff, mail: mail };
  }
  return { key: String(r.key), isNew: false, diff: [], mail: null };
}

function smxNorm_(s) { return stfStr_(s).normalize('NFKC').replace(/\s+/g, '').toUpperCase(); }

function smxCycle_(v, label) {
  const s = stfStr_(v).normalize('NFKC');
  if (!s) return '';
  if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > SMX_CYCLE_MAX) {
    throw new Error(label + 'は 1〜' + SMX_CYCLE_MAX + ' の数字（月）にしてください：' + v);
  }
  return Number(s);
}

// saveMaster に渡す値を作る（今の値＋画面から来た値）
function smxMerge_(m, before, v) {
  const out = {};
  m.fields.forEach(function (f) {
    if (f.type === 'fv' || f.type === 'ro' || f.type === 'status') return;
    let x;
    if (Object.prototype.hasOwnProperty.call(v, f.col)) x = v[f.col];
    else if (before) x = before[f.col];
    else x = '';
    if (f.type === 'active') {
      // 画面からは true/false、今の値は 〇/空
      x = (x === true || x === 'true' || stfStr_(x) === ACTIVE) ? 'true' : (before || Object.prototype.hasOwnProperty.call(v, f.col) ? 'false' : 'true');
    } else if (f.type === 'date' && x instanceof Date) {
      x = Utilities.formatDate(x, 'Asia/Tokyo', 'yyyy-MM-dd');
    } else if (x === null || x === undefined) {
      x = '';
    }
    out[f.col] = (typeof x === 'number') ? String(x) : x;
  });
  return out;
}

function smxShow_(f, x) {
  if (f.type === 'active') return stfStr_(x) === ACTIVE ? '有効' : '無効';
  if (x instanceof Date) return Utilities.formatDate(x, 'Asia/Tokyo', 'yyyy/MM/dd');
  return stfStr_(x);
}

// 変わった列を「列名：前 → 後」で
function smxDiff_(m, before, after) {
  if (!before) return [];
  const out = [];
  m.fields.forEach(function (f) {
    if (f.pk || f.type === 'order' || f.type === 'ro') return;
    if (f.type === 'fv' && f.col !== '点検表名') return;
    if (f.type === 'ref' && m.fields.some(function (g) { return g.type === 'fv'; }) && f.col === '点検表ID') return;
    const a = smxShow_(f, before[f.col]), b = smxShow_(f, after[f.col]);
    if (a !== b) out.push(f.col + '：' + (a || '（空）') + ' → ' + (b || '（空）'));
  });
  return out;
}

/* =============================================================
 *  点検項目
 * ============================================================= */

// 点検表の項目（表示順）。点検結果で使われたものには used:true
function smxItems(chkId) {
  chkId = stfStr_(chkId);
  const chk = findRow(SHEET.CHK, '点検表ID', chkId, { fresh: true });
  if (!chk) throw new Error('点検表が見つかりません：' + chkId);
  const used = smxUsedItems_();
  const items = getTable(SHEET.ITM, { fresh: true }).rows
    .filter(function (r) { return stfStr_(r['点検表ID']) === chkId; })
    .sort(function (a, b) { return (Number(a['表示順']) || 0) - (Number(b['表示順']) || 0); })
    .map(function (r) {
      const id = stfStr_(r['点検項目ID']);
      return { id: id, name: stfStr_(r['項目名']), type: stfStr_(r['入力形式']) || '○×',
               required: stfStr_(r['必須']) === ACTIVE, memo: stfStr_(r['備考']), used: !!used[id] };
    });
  return { chk: { id: chkId, name: stfStr_(chk['点検表名']), kind: stfStr_(chk['点検区分']) }, items: items };
}

function smxUsedItems_() {
  const used = {};
  getTable(SHEET.RES, { fresh: true }).rows.forEach(function (r) {
    const k = stfStr_(r['点検項目ID']);
    if (k) used[k] = 1;
  });
  return used;
}

/**
 * 点検表の項目をまとめて保存（並びは配列の順）。
 * p = { userId, chkId, items:[{ id(既存なら), name, type, required, memo }] }
 *   ・配列に無くなった項目は消す。ただし点検結果で使われた項目は消せない（エラー）
 */
function smxSaveItems(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  const chkId = stfStr_(p.chkId);
  const chk = findRow(SHEET.CHK, '点検表ID', chkId, { fresh: true });
  if (!chk) throw new Error('点検表が見つかりません：' + chkId);
  const list = (p.items || []).map(function (x, i) {
    const name = stfStr_(x.name);
    if (!name) throw new Error((i + 1) + '番目の項目名が空です');
    const type = SMX_ITEM_TYPES.indexOf(stfStr_(x.type)) >= 0 ? stfStr_(x.type) : '○×';
    return { id: stfStr_(x.id), name: name, type: type, required: !!x.required, memo: stfStr_(x.memo), order: i + 1 };
  });
  if (!list.length) throw new Error('項目が1つもありません');

  const cur = getTable(SHEET.ITM, { fresh: true }).rows.filter(function (r) { return stfStr_(r['点検表ID']) === chkId; });
  const curById = {};
  cur.forEach(function (r) { curById[stfStr_(r['点検項目ID'])] = r; });
  const keep = {};
  list.forEach(function (x) { if (x.id) keep[x.id] = 1; });
  const removed = cur.filter(function (r) { return !keep[stfStr_(r['点検項目ID'])]; });
  const used = smxUsedItems_();
  const blocked = removed.filter(function (r) { return used[stfStr_(r['点検項目ID'])]; });
  if (blocked.length) {
    throw new Error('点検の記録で使われた項目は消せません：' + blocked.map(function (r) { return stfStr_(r['項目名']); }).join('、')
      + '\n（名前を変えるか、必須を外してください）');
  }

  const log = [];
  const chkName = stfStr_(chk['点検表名']);
  withLock(function () {
    const ids = smxNextItemIds_(list.filter(function (x) { return !(x.id && curById[x.id]); }).length);
    list.forEach(function (x) {
      const rec = { '点検表ID': chkId, '点検表名': chkName, '表示順': x.order, '項目名': x.name,
                    '入力形式': x.type, '必須': x.required ? ACTIVE : '', '備考': x.memo };
      if (x.id && curById[x.id]) {
        const b = curById[x.id];
        const ch = [];
        if (stfStr_(b['項目名']) !== x.name) ch.push('「' + stfStr_(b['項目名']) + '」→「' + x.name + '」');
        if ((stfStr_(b['入力形式']) || '○×') !== x.type) ch.push('入力形式 ' + (stfStr_(b['入力形式']) || '○×') + '→' + x.type);
        if ((stfStr_(b['必須']) === ACTIVE) !== x.required) ch.push(x.required ? '必須にした' : '必須を外した');
        if (Number(b['表示順']) !== x.order || ch.length || stfStr_(b['備考']) !== x.memo) {
          updateRow(SHEET.ITM, '点検項目ID', x.id, rec);
        }
        if (ch.length) log.push('✏️ ' + x.name + '：' + ch.join('、'));
      } else {
        rec['点検項目ID'] = ids.shift();
        appendRows(SHEET.ITM, [rec]);
        log.push('🆕 ' + x.name + '（' + x.type + (x.required ? '・必須' : '') + '）');
      }
    });
    removed.forEach(function (r) {
      deleteRowsWhere(SHEET.ITM, '点検項目ID', stfStr_(r['点検項目ID']));
      log.push('🗑 ' + stfStr_(r['項目名']));
    });
  });
  const order = list.map(function (x) { return x.id; }).filter(String);
  const before = cur.slice().sort(function (a, b) { return (Number(a['表示順']) || 0) - (Number(b['表示順']) || 0); })
    .map(function (r) { return stfStr_(r['点検項目ID']); }).filter(function (id) { return keep[id]; });
  if (order.join(',') !== before.join(',')) log.push('↕️ 並び順を変えた');

  let mail = null;
  if (log.length) {
    const L = ['📋 点検項目を変更しました（担当者メニュー）', '', '📋 ' + chkName + '（' + chkId + '）', ''];
    log.forEach(function (x) { L.push('・' + x); });
    L.push('', '項目は全部で ' + list.length + ' 個', '',
           '🙋 変更した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
           '🕘 日時　　　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
    mail = stfSend_(u, '【マスタの変更】点検項目：' + chkName, L, '', '（この内容で登録しました。控えとしてお送りしています）');
    stfLog_('ok', '📋 点検項目 ' + chkName + '（' + chkId + '）' + log.join(' / ') + '　by ' + stfStr_(u['ユーザー名']));
  }
  return { changes: log, mail: mail, items: smxItems(chkId).items };
}

/**
 * 点検表を複製して新しく作る（項目も全部コピー）。
 * p = { userId, srcId, name, kind, catId(任意：この機器区分に新しい点検表を付ける) }
 */
function smxCopyChk(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  const src = findRow(SHEET.CHK, '点検表ID', stfStr_(p.srcId), { fresh: true });
  if (!src) throw new Error('複製元の点検表が見つかりません：' + p.srcId);
  const name = stfStr_(p.name);
  if (!name) throw new Error('新しい点検表の名前を入れてください');

  const r = smxSaveQuiet_('chk', '', { '点検表名': name, '点検区分': stfStr_(p.kind) || stfStr_(src['点検区分']) || '部署点検',
                                      '有効': 'true', '備考': '「' + stfStr_(src['点検表名']) + '」から複製' });
  const newId = String(r.key);
  const items = getTable(SHEET.ITM, { fresh: true }).rows
    .filter(function (x) { return stfStr_(x['点検表ID']) === stfStr_(src['点検表ID']); })
    .sort(function (a, b) { return (Number(a['表示順']) || 0) - (Number(b['表示順']) || 0); });
  withLock(function () {
    const ids = smxNextItemIds_(items.length);
    items.forEach(function (x, i) {
      appendRows(SHEET.ITM, [{
        '点検項目ID': ids[i],
        '点検表ID': newId, '点検表名': name, '表示順': i + 1, '項目名': stfStr_(x['項目名']),
        '入力形式': stfStr_(x['入力形式']) || '○×', '必須': stfStr_(x['必須']), '備考': stfStr_(x['備考'])
      }]);
    });
  });

  let catName = '';
  if (stfStr_(p.catId)) {
    const cat = findRow(SHEET.CAT, '機器区分ID', stfStr_(p.catId), { fresh: true });
    if (cat) {
      smxSaveQuiet_('cat', stfStr_(p.catId), { '点検表ID': newId });
      catName = stfStr_(cat['機器区分名']);
    }
  }

  const L = ['📋 点検表を複製して作りました（担当者メニュー）', '',
             '🆕 ' + name + '（' + newId + '）',
             '📄 複製元　' + stfStr_(src['点検表名']) + '（' + stfStr_(src['点検表ID']) + '）・項目 ' + items.length + ' 個'];
  if (catName) L.push('🗂 この点検表を使う機器区分　' + catName);
  L.push('', '🙋 作った人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
         '🕘 日時　　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
  const mail = stfSend_(u, '【マスタの追加】点検表：' + name, L, '', '（この内容で登録しました。控えとしてお送りしています）');
  stfLog_('ok', '📋 点検表を複製 ' + stfStr_(src['点検表名']) + ' → ' + name + '（' + newId + '）' + (catName ? '　区分：' + catName : '')
    + '　by ' + stfStr_(u['ユーザー名']));
  return { key: newId, items: items.length, mail: mail };
}

// 新しい点検項目IDを n 個まとめて作る（今いちばん大きい番号の続き。桁は今のIDに合わせる）
//   1件ずつ nextId_ を呼ぶと、同じ番号が続けて出ることがあるため、まとめて数える
function smxNextItemIds_(n) {
  const prefix = MASTERS.item.idGen.prefix;
  let max = 0, width = MASTERS.item.idGen.digits;
  getTable(SHEET.ITM, { fresh: true }).rows.forEach(function (r) {
    const m = stfStr_(r['点検項目ID']).match(new RegExp('^' + prefix + '(\\d+)$'));
    if (!m) return;
    max = Math.max(max, Number(m[1]));
    width = Math.max(width, m[1].length);
  });
  const out = [];
  for (let i = 1; i <= n; i++) out.push(prefix + String(max + i).padStart(width, '0'));
  return out;
}

// 通知・記録なしで saveMaster（複製の途中で使う）
function smxSaveQuiet_(name, key, v) {
  const m = MASTERS[name];
  const before = key ? findRow(m.sheet, m.key, key, { fresh: true }) : null;
  return saveMaster({ name: name, key: key || null, values: smxMerge_(m, before, v) });
}

/* =============================================================
 *  機器の区分・周期
 * ============================================================= */

function smxGetDevice(kanriNo) {
  const d = findRow(SHEET.DEV, '管理番号', stfStr_(kanriNo).toUpperCase(), { fresh: true })
         || findRow(SHEET.DEV, '管理番号', stfStr_(kanriNo), { fresh: true });
  if (!d) throw new Error('管理番号が見つかりません：' + kanriNo);
  const cat = stfStr_(d['機器区分ID']) ? (findRow(SHEET.CAT, '機器区分ID', stfStr_(d['機器区分ID']), { fresh: true }) || {}) : {};
  return {
    kanriNo: stfStr_(d['管理番号']), name: stfStr_(d['機器名']), maker: stfStr_(d['メーカー名']), model: stfStr_(d['型番']),
    dept: stfStr_(d['部署名']), loc: stfStr_(d['保管場所名']), status: stfStr_(d['ステータス']),
    catId: stfStr_(d['機器区分ID']), catName: stfStr_(d['機器区分名']),
    catDept: stfStr_(cat['部署点検周期(月)']), catMaker: stfStr_(cat['業者点検周期(月)']),
    ovDept: stfStr_(d[DUE_OV_DEPT]), ovMaker: stfStr_(d[DUE_OV_MAKER])
  };
}

/**
 * p = { userId, kanriNo, catId, ovDept, ovMaker }（ovDept・ovMaker は空なら機器区分の周期に戻す）
 */
function smxSaveDevice(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  const before = smxGetDevice(p.kanriNo);
  const catId = stfStr_(p.catId);
  if (catId && !findRow(SHEET.CAT, '機器区分ID', catId, { fresh: true })) throw new Error('機器区分が見つかりません：' + catId);
  const ovD = smxCycle_(p.ovDept, '部署点検の周期'), ovM = smxCycle_(p.ovMaker, '業者点検の周期');

  const values = { '機器区分ID': catId };
  values[DUE_OV_DEPT] = ovD;
  values[DUE_OV_MAKER] = ovM;
  updateDevice({ key: before.kanriNo, values: values });
  try { refreshAllFv(); } catch (e) { /* 名前の列は次の保存で揃う */ }
  const after = smxGetDevice(before.kanriNo);

  const show = function (ov, base) { return ov ? ov + 'か月（この機器だけ）' : (base ? base + 'か月（機器区分のまま）' : 'なし'); };
  const diff = [];
  if (before.catId !== after.catId) diff.push('機器区分：' + (before.catName || '未設定') + ' → ' + (after.catName || '未設定'));
  const bD = show(before.ovDept, before.catDept), aD = show(after.ovDept, after.catDept);
  const bM = show(before.ovMaker, before.catMaker), aM = show(after.ovMaker, after.catMaker);
  if (bD !== aD) diff.push('部署点検の周期：' + bD + ' → ' + aD);
  if (bM !== aM) diff.push('業者点検の周期：' + bM + ' → ' + aM);
  if (!diff.length) return { kanriNo: after.kanriNo, diff: [], mail: null, dev: after };

  const L = ['🩺 機器の区分・周期を変更しました（担当者メニュー）', '',
             '🏷 管理番号　' + after.kanriNo, '🩺 機器名　　' + after.name + (after.model ? '（' + after.model + '）' : ''),
             '🏢 部署　　　' + after.dept + '・' + after.loc, ''];
  diff.forEach(function (x) { L.push('・' + x); });
  L.push('', '🙋 変更した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
         '🕘 日時　　　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
  const mail = stfSend_(u, '【マスタの変更】機器：' + after.kanriNo + ' ' + after.name, L, after.kanriNo,
                        '（この内容で登録しました。控えとしてお送りしています）');
  stfLog_('ok', '🩺 区分・周期 ' + after.kanriNo + ' ' + diff.join(' / ') + '　by ' + stfStr_(u['ユーザー名']));
  return { kanriNo: after.kanriNo, diff: diff, mail: mail, dev: after };
}

/* =============================================================
 *  はじめにやること（エディタから1回だけ）
 * ============================================================= */

function staffMasterSetup() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.DEV);
  if (!sh) throw new Error('機器マスタのシートが見つかりません');
  const out = [];
  [DUE_OV_DEPT, DUE_OV_MAKER].forEach(function (col) {
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    if (head.indexOf(col) >= 0) { out.push('✅ 機器マスタに「' + col + '」の列があります'); return; }
    // 「保守契約有無」の右に入れる（無ければ最後）
    const at = head.indexOf(col === DUE_OV_DEPT ? '保守契約有無' : DUE_OV_DEPT);
    if (at >= 0) { sh.insertColumnAfter(at + 1); sh.getRange(1, at + 2).setValue(col); }
    else sh.getRange(1, head.length + 1).setValue(col);
    out.push('🆕 機器マスタに「' + col + '」の列を足しました');
  });
  out.push('💡 空なら機器区分の周期。数字（月）を入れた機器だけ、その周期で期限を出します。');
  out.push('⚠️ スプレッドシートの「医療機器管理台帳」シートの数式は機器区分の周期のままです。画面（台帳ビュー・カルテ・帳票）は上書きを使います。');
  const msg = out.join('\n');
  Logger.log(msg);
  return msg;
}
