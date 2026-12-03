/*** 医療機器DX台帳 ─ 担当者メニュー（部署の担当者がスマホで使う） ****************
 *  staff.gs
 *
 *  ?p=staff で開く、部署の担当者向けの画面（staffs.html）のサーバー側です。
 *  いまできること
 *    🔀 移設（部署・保管場所を変える）／🗑 廃棄・紛失
 *        ・管理番号・機器名などで探すか、QRの写真から読む（読めるのは Android の Chrome など）
 *        ・中身は履歴画面のアクション登録（action.gs の submitAction）と同じ。履歴が残り、機器マスタも変わる
 *        ・管理者と本人（控え）にメールで知らせる
 *    🆕 機器の導入
 *        ・管理番号は自動で振る（numbering.gs。A5001 からの連番）
 *        ・銘板の写真をその場で撮って、書類ボックスの「機器写真」に入れる
 *        ・機器区分は「わからない」も選べる（あとで管理者が決める）
 *        ・メーカーが一覧に無ければ、その場で追加できる
 *        ・同じ型番・製造番号の機器が既にあれば、登録の前に確かめる
 *        ・登録したら、管理者と登録した本人（控え）にメールで知らせる
 *  これから足すもの（画面には「準備中」で出している）
 *    ⚙️ マスタ設定
 *
 *  パスワード
 *    スクリプトプロパティ STAFF_PW（担当者みんなで共通の1つ）。管理画面のパスワードでも入れる。
 *    現場の点検パスワード（INSPECT_PW）とは別にすること。
 *
 *  はじめにやること（1回だけ）
 *    1. スクリプトプロパティに STAFF_PW を入れる
 *    2. staffSetup を実行する（ユーザーマスタに「メールアドレス」の列を足し、設定を確かめる）
 *    3. ユーザーマスタの「メールアドレス」に、担当者のアドレスを入れる（控えのメールが届く）
 *
 *  使っているもの（ほかのファイルにある）
 *    getTable / findRow / SHEET / ACTIVE … データ層    registerDevice … app.gs
 *    nextKanriNo_ / peekKanriNo … numbering.gs        assertLocDept_ / saveMaster … master.gs
 *    uploadFile … filebox.gs    issueToken_ / checkToken_ / prop_ / appUrl_ … web.gs
 *    smRecipients_ … summary.gs    mailLooksOk_ / mailFooter_ / MAIL_FROM_NAME / ntfProp_ … notify.gs
 **********************************************************************/

const STF_SCOPE   = 'staff';
const STF_LOG     = 'STAFF';
const STF_PHOTO_KIND = '機器写真';
const STF_RECENT  = 8;             // ホームに出す「最近の導入」の件数
const STF_MAIL_COL = 'メールアドレス';
const STF_GONE = ['廃棄', '紛失'];           // もう移設・廃棄できない状態
const STF_RECENT_ACTS = { ACT001: '🆕 導入', ACT008: '🔀 移設', ACT011: '🗑 廃棄・紛失' };

/* =============================================================
 *  ログイン
 * ============================================================= */

// 担当者のパスワード（STAFF_PW）か、管理画面のパスワードで入れる
function staffLogin(pw) {
  pw = String(pw || '').trim();
  Utilities.sleep(400);                          // 総当たり対策のささやかな遅延
  const staff = String(prop_('STAFF_PW')).trim();
  const admin = String(prop_('ADMIN_PW')).trim();
  if (!staff && !admin) return { ok: false, why: 'パスワードが設定されていません（情報システム課へ）' };
  if (!pw || (pw !== staff && pw !== admin)) return { ok: false };
  return { ok: true, token: issueToken_(STF_SCOPE) };
}

// 担当者のトークンか、管理画面のトークンなら通す
function checkStaff_(token) {
  try { checkToken_(token, STF_SCOPE); return STF_SCOPE; } catch (e) {}
  checkToken_(token, 'admin');
  return 'admin';
}

function staffPing(token) {
  try { checkStaff_(token); return true; } catch (e) { return false; }
}

/* =============================================================
 *  画面に渡す選択肢
 * ============================================================= */

function stfStr_(v) { return v == null ? '' : String(v).trim(); }

function getStaffContext() {
  const active = function (r) { return stfStr_(r['有効']) === ACTIVE; };

  const users = getTable(SHEET.USR, { fresh: true }).rows.filter(active).map(function (r) {
    return { id: stfStr_(r['職員番号']), name: stfStr_(r['ユーザー名']), deptId: stfStr_(r['部署ID']),
             dept: stfStr_(r['部署名']), mail: stfStr_(r[STF_MAIL_COL]) };
  });
  const depts = getTable(SHEET.DEPT, { fresh: true }).rows.filter(active).map(function (r) {
    return { id: stfStr_(r['部署ID']), name: stfStr_(r['部署名']) };
  });
  const locs = getTable(SHEET.LOC, { fresh: true }).rows.filter(active).map(function (r) {
    return { id: stfStr_(r['保管場所ID']), name: stfStr_(r['保管場所名']), deptId: stfStr_(r['部署ID']),
             site: stfStr_(r['拠点']) };
  });
  const makers = getTable(SHEET.MKR, { fresh: true }).rows.filter(active).map(function (r) {
    return { id: stfStr_(r['メーカーID']), name: stfStr_(r['メーカー名']) };
  });
  const cats = getTable(SHEET.CAT, { fresh: true }).rows.filter(active).map(function (r) {
    return { id: stfStr_(r['機器区分ID']), name: stfStr_(r['機器区分名']), sheet: stfStr_(r['点検表名']),
             dept: stfStr_(r['部署点検周期(月)']), maker: stfStr_(r['業者点検周期(月)']),
             tokutei: stfStr_(r['特定保守管理医療機器']) === ACTIVE };
  });
  // 機器区分ごとの台数と、使っている部署（一覧から選ぶ窓で「うちの部署で使っている」に絞るため）
  const use = {};
  getTable(SHEET.DEV, { fresh: true }).rows.forEach(function (d) {
    if (STF_GONE.indexOf(stfStr_(d['ステータス'])) >= 0) return;
    const id = stfStr_(d['機器区分ID']);
    if (!id) return;
    const u = use[id] || (use[id] = { n: 0, depts: {} });
    u.n++;
    const dp = stfStr_(d['部署ID']);
    if (dp) u.depts[dp] = 1;
  });
  cats.forEach(function (c) {
    const u = use[c.id];
    c.devs = u ? u.n : 0;
    c.depts = u ? Object.keys(u.depts) : [];
  });

  const byName = function (a, b) { return a.name.localeCompare(b.name, 'ja'); };
  depts.sort(byName); makers.sort(byName); cats.sort(byName);

  let next = '';
  try { next = peekKanriNo(); } catch (e) { next = ''; }

  return {
    users: users, depts: depts, locs: locs, makers: makers, cats: cats,
    next: next, recent: stfRecent_(), today: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'),
    mailCol: STF_MAIL_COL
  };
}

// 最近の導入・移設・廃棄（新しい順）
function stfRecent_() {
  try {
    const devs = {};
    getTable(SHEET.DEV, { fresh: true }).rows.forEach(function (d) { devs[stfStr_(d['管理番号'])] = d; });
    const users = {};
    getTable(SHEET.USR, { fresh: true }).rows.forEach(function (u) { users[stfStr_(u['職員番号'])] = stfStr_(u['ユーザー名']); });
    const list = getTable(SHEET.HIS, { fresh: true }).rows
      .filter(function (h) { return !!STF_RECENT_ACTS[stfStr_(h['アクションID'])]; })
      .map(function (h) {
        const reg = h['登録日時'] instanceof Date ? h['登録日時'] : new Date(h['登録日時']);
        return { h: h, t: isNaN(reg.getTime()) ? 0 : reg.getTime() };
      })
      .sort(function (a, b) { return b.t - a.t; })
      .slice(0, STF_RECENT);
    return list.map(function (x) {
      const no = stfStr_(x.h['管理番号']);
      const d = devs[no] || {};
      return { kanriNo: no, name: stfStr_(d['機器名']), dept: stfStr_(d['部署名']),
               act: STF_RECENT_ACTS[stfStr_(x.h['アクションID'])] || '',
               user: users[stfStr_(x.h['職員番号(実施者)'])] || '',
               at: x.t ? Utilities.formatDate(new Date(x.t), 'Asia/Tokyo', 'M/d HH:mm') : '' };
    });
  } catch (e) {
    return [];
  }
}

/* =============================================================
 *  機器の導入
 * ============================================================= */

/**
 * @param {Object} p
 *   userId   : 登録する人（職員番号）
 *   values   : { 機器名, メーカーID, メーカー名(新規のとき), 型番, 製造番号, 部署ID, 保管場所ID,
 *                使用開始日(yyyy-MM-dd), 機器区分ID(''＝わからない), クラス分類, 保守契約有無, 資産番号, 備考 }
 *   photo    : { mime, data(base64), name } 銘板の写真
 *   force    : true なら、同じ型番・製造番号の機器があっても登録する
 * @return {Object} { kanriNo, hid, mail:{ok,ng}, photo:'ok'|'ng'|'', newMaker, dup }
 */
function staffRegisterDevice(p) {
  p = p || {};
  const v = p.values || {};
  const userId = stfStr_(p.userId);
  if (!userId) throw new Error('🙋 登録する人を選んでください');
  const user = findRow(SHEET.USR, '職員番号', userId, { fresh: true });
  if (!user) throw new Error('🙋 登録する人がユーザーマスタに見つかりません：' + userId);

  // ---- 必須 ----
  if (!stfStr_(v['メーカーID']) && stfStr_(v['メーカー名'])) v['メーカーID'] = '';
  const need = [
    ['機器名', '🩺 機器名'], ['メーカー', '🏭 メーカー'], ['型番', '🔤 型番'], ['製造番号', '🔢 製造番号'],
    ['部署ID', '🏢 部署'], ['保管場所ID', '📍 保管場所'], ['使用開始日', '🗓 使用開始日']
  ];
  const miss = need.filter(function (x) {
    if (x[0] === 'メーカー') return !stfStr_(v['メーカーID']) && !stfStr_(v['メーカー名']);
    return !stfStr_(v[x[0]]);
  }).map(function (x) { return x[1]; });
  if (miss.length) throw new Error('入っていない項目があります：' + miss.join('・'));
  if (!p.photo || !p.photo.data) throw new Error('📷 銘板の写真を撮ってください');

  const start = stfDate_(v['使用開始日']);
  if (!start) throw new Error('🗓 使用開始日の形がおかしいです：' + v['使用開始日']);

  assertLocDept_(v['部署ID'], v['保管場所ID']);

  // ---- 同じ機器の二重登録を確かめる（型番＋製造番号が同じ） ----
  if (!p.force) {
    const model = stfNorm_(v['型番']), serial = stfNorm_(v['製造番号']);
    const dup = getTable(SHEET.DEV, { fresh: true }).rows.filter(function (d) {
      return serial && stfNorm_(d['製造番号']) === serial && stfNorm_(d['型番']) === model;
    }).map(function (d) {
      return { kanriNo: stfStr_(d['管理番号']), name: stfStr_(d['機器名']), dept: stfStr_(d['部署名']),
               status: stfStr_(d['ステータス']) };
    });
    if (dup.length) return { dup: dup };
  }

  // ---- メーカーが一覧に無ければ追加 ----
  let makerId = stfStr_(v['メーカーID']);
  let newMaker = '';
  if (!makerId) {
    const name = stfStr_(v['メーカー名']);
    const hit = getTable(SHEET.MKR, { fresh: true }).rows.filter(function (m) {
      return stfNorm_(m['メーカー名']) === stfNorm_(name);
    })[0];
    if (hit) {
      makerId = stfStr_(hit['メーカーID']);
    } else {
      const r = saveMaster({ name: 'maker', values: { 'メーカー名': name, '有効': 'true', '備考': '担当者メニューから追加' } });
      makerId = String(r.key);
      newMaker = name;
    }
  }

  // ---- 機器マスタ＋導入履歴（管理番号はここで自動で振られる） ----
  const values = {
    '管理番号'    : '',
    '機器名'      : stfStr_(v['機器名']),
    '機器区分ID'  : stfStr_(v['機器区分ID']),
    'メーカーID'  : makerId,
    'クラス分類'  : stfStr_(v['クラス分類']),
    '型番'        : stfStr_(v['型番']),
    '製造番号'    : stfStr_(v['製造番号']),
    '資産番号'    : stfStr_(v['資産番号']),
    '使用開始日'  : start,
    '保守契約有無': stfStr_(v['保守契約有無']),
    '部署ID'      : stfStr_(v['部署ID']),
    '保管場所ID'  : stfStr_(v['保管場所ID']),
    '備考'        : stfStr_(v['備考'])
  };
  // コピーして導入：もとの機器の「この機器だけの周期」も写す（列があるときだけ）
  const ovD = stfCycle_(v[DUE_OV_DEPT], '部署点検'), ovM = stfCycle_(v[DUE_OV_MAKER], '業者点検');
  if ((ovD || ovM) && stfHasOv_()) {
    values[DUE_OV_DEPT] = ovD;
    values[DUE_OV_MAKER] = ovM;
  }
  const reg = registerDevice({ values: values, userId: userId, introDate: Utilities.formatDate(start, 'Asia/Tokyo', 'yyyy-MM-dd') });
  try { if (typeof refreshAllFv === 'function') refreshAllFv(); } catch (e) { /* 名前の列は次の保存で揃う */ }
  const kanriNo = reg.kanriNo;

  // ---- 銘板の写真 ----
  let photo = '';
  try {
    const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmm');
    const ext = /png/i.test(String(p.photo.mime)) ? '.png' : '.jpg';
    uploadFile({ kanriNo: kanriNo, kind: STF_PHOTO_KIND, name: '銘板_' + stamp + ext,
                 mime: p.photo.mime || 'image/jpeg', data: p.photo.data });
    photo = 'ok';
  } catch (e) {
    photo = 'ng';
    stfLog_('ng', kanriNo + ' 銘板の写真を保存できませんでした：' + e.message);
  }

  // ---- 通知メール ----
  const dev = findRow(SHEET.DEV, '管理番号', kanriNo, { fresh: true }) || {};
  const cat = stfStr_(v['機器区分ID']) ? findRow(SHEET.CAT, '機器区分ID', stfStr_(v['機器区分ID']), { fresh: true }) : null;
  const mail = stfNotifyIntro_({
    dev: dev, cat: cat, user: user, newMaker: newMaker, photo: photo,
    start: Utilities.formatDate(start, 'Asia/Tokyo', 'yyyy/MM/dd')
  });

  stfLog_('ok', '🆕 導入 ' + kanriNo + ' ' + values['機器名'] + '（' + stfStr_(dev['部署名']) + '）by '
    + stfStr_(user['ユーザー名']) + '（' + userId + '）　メール ' + mail.ok.length + '人'
    + (newMaker ? '　🏭 メーカー追加：' + newMaker : '')
    + (stfStr_(p.copyFrom) ? '　📄 ' + stfStr_(p.copyFrom) + ' をコピー' : ''));

  return {
    kanriNo: kanriNo, hid: reg.hid, photo: photo, newMaker: newMaker, mail: mail,
    name: values['機器名'], dept: stfStr_(dev['部署名']), loc: stfStr_(dev['保管場所名']),
    catName: cat ? stfStr_(cat['機器区分名']) : '', inspectUrl: appUrl_() + '?id=' + encodeURIComponent(kanriNo)
  };
}

function stfNorm_(s) {
  return stfStr_(s).normalize('NFKC').replace(/[\s\-‐－ー_]/g, '').toUpperCase();
}

function stfDate_(s) {
  if (s instanceof Date) return isNaN(s.getTime()) ? null : s;
  const m = stfStr_(s).match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}

/* =============================================================
 *  移設・廃棄
 * ============================================================= */

// 1台ぶん（移設・廃棄の画面に出す）
/**
 * コピーして導入：もとにする機器の中身（製造番号・資産番号・写真・使用開始日・備考は写さない）
 * 廃棄・紛失の機器も、買い替えのもとにできるように返す
 */
function staffCopySource(kanriNo) {
  const key = stfStr_(kanriNo);
  if (!key) throw new Error('管理番号を入れてください');
  const d = findRow(SHEET.DEV, '管理番号', key.toUpperCase(), { fresh: true })
         || findRow(SHEET.DEV, '管理番号', key, { fresh: true });
  if (!d) throw new Error('管理番号が見つかりません：' + key);
  const hasOv = stfHasOv_();
  return {
    kanriNo : stfStr_(d['管理番号']),
    name    : stfStr_(d['機器名']),
    makerId : stfStr_(d['メーカーID']),
    maker   : stfStr_(d['メーカー名']),
    model   : stfStr_(d['型番']),
    deptId  : stfStr_(d['部署ID']),
    dept    : stfStr_(d['部署名']),
    locId   : stfStr_(d['保管場所ID']),
    loc     : stfStr_(d['保管場所名']),
    catId   : stfStr_(d['機器区分ID']),
    catName : stfStr_(d['機器区分名']),
    cls     : stfStr_(d['クラス分類']),
    contract: stfStr_(d['保守契約有無']),
    ovDept  : hasOv ? stfStr_(d[DUE_OV_DEPT]) : '',
    ovMaker : hasOv ? stfStr_(d[DUE_OV_MAKER]) : '',
    status  : stfStr_(d['ステータス'])
  };
}

// 機器マスタに「周期の上書き」の列があるか（staffMasterSetup で足す列）
function stfHasOv_() {
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.DEV);
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    return head.indexOf(DUE_OV_DEPT) >= 0 && head.indexOf(DUE_OV_MAKER) >= 0;
  } catch (e) { return false; }
}

// 周期の上書き（1〜120 の整数か空）
function stfCycle_(v, label) {
  const t = stfStr_(v).normalize('NFKC');
  if (!t) return '';
  const n = Number(t);
  if (!(n >= 1 && n <= 120 && Math.floor(n) === n)) throw new Error('🔁 ' + label + 'の周期は 1〜120 の数字で入れてください：' + v);
  return n;
}

function staffGetDevice(kanriNo) {
  const d = findDeviceForAction(kanriNo);
  d.gone = STF_GONE.indexOf(d.status) >= 0;
  d.thumb = '';
  try { const t = getThumb(d.kanriNo); if (t && t.ok && t.dataUrl) d.thumb = t.dataUrl; } catch (e) {}
  return d;
}

function stfUser_(userId) {
  userId = stfStr_(userId);
  if (!userId) throw new Error('🙋 操作する人を選んでください');
  const u = findRow(SHEET.USR, '職員番号', userId, { fresh: true });
  if (!u) throw new Error('🙋 ユーザーマスタに見つかりません：' + userId);
  return u;
}

function stfFmtDay_(s) {
  const d = stfDate_(s);
  if (!d) throw new Error('🗓 日付の形がおかしいです：' + s);
  return d;
}

/**
 * 移設。p = { userId, kanriNo, deptId, locId, date(yyyy-MM-dd), memo }
 */
function staffMove(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  const before = findDeviceForAction(p.kanriNo);
  if (STF_GONE.indexOf(before.status) >= 0) throw new Error('この機器は「' + before.status + '」なので移設できません');
  const deptId = stfStr_(p.deptId), locId = stfStr_(p.locId);
  if (!deptId || !locId) throw new Error('🏢 移す先の部署と保管場所を選んでください');
  if (deptId === before.deptId && locId === before.locId) throw new Error('今と同じ部署・保管場所です');
  const day = stfFmtDay_(p.date);

  const r = submitAction({
    kanriNo: before.kanriNo, actId: 'ACT008', userId: stfStr_(p.userId),
    date: Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy-MM-dd'), memo: stfStr_(p.memo),
    newDeptId: deptId, newLocId: locId
  });
  const after = findDeviceForAction(before.kanriNo);

  const where = function (x) { return x.dept + '・' + x.loc + (x.site ? '（' + x.site + '）' : ''); };
  const L = [
    '🔀 医療機器が移設されました（担当者メニュー）', '',
    '🏷 管理番号　' + before.kanriNo,
    '🩺 機器名　　' + before.name + (before.model ? '（' + before.model + '）' : ''),
    '📍 移設前　　' + where(before),
    '📍 移設後　　' + where(after),
    '🗓 移設日　　' + Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy/MM/dd')
  ];
  if (stfStr_(p.memo)) L.push('📝 備考　　　' + stfStr_(p.memo));
  L.push('', '🙋 登録した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
         '🕘 登録日時　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
  const mail = stfSend_(u, '【機器の移設】' + before.kanriNo + ' ' + before.name + '（' + before.dept + ' → ' + after.dept + '）',
                        L, before.kanriNo, '（この内容で移設を登録しました。控えとしてお送りしています）');

  stfLog_('ok', '🔀 移設 ' + before.kanriNo + ' ' + before.name + '（' + where(before) + ' → ' + where(after) + '）by '
    + stfStr_(u['ユーザー名']) + '（' + stfStr_(p.userId) + '）　メール ' + mail.ok.length + '人');
  return { kanriNo: before.kanriNo, name: before.name, hid: r.hid, before: where(before), after: where(after), mail: mail };
}

/**
 * 廃棄・紛失。p = { userId, kanriNo, kind:'廃棄'|'紛失', date(yyyy-MM-dd), memo }
 */
function staffDispose(p) {
  p = p || {};
  const u = stfUser_(p.userId);
  const dev = findDeviceForAction(p.kanriNo);
  if (STF_GONE.indexOf(dev.status) >= 0) throw new Error('この機器はもう「' + dev.status + '」になっています');
  const kind = stfStr_(p.kind);
  if (STF_GONE.indexOf(kind) < 0) throw new Error('「廃棄」か「紛失」を選んでください');
  const day = stfFmtDay_(p.date);

  const r = submitAction({
    kanriNo: dev.kanriNo, actId: 'ACT011', userId: stfStr_(p.userId),
    date: Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy-MM-dd'), memo: stfStr_(p.memo), newStatus: kind
  });

  const L = [
    (kind === '廃棄' ? '🗑 医療機器が廃棄されました' : '❓ 医療機器が紛失として登録されました') + '（担当者メニュー）', '',
    '🏷 管理番号　' + dev.kanriNo,
    '🩺 機器名　　' + dev.name + (dev.model ? '（' + dev.model + '）' : ''),
    '🏭 メーカー　' + dev.maker,
    '🏢 部署　　　' + dev.dept + '・' + dev.loc + (dev.site ? '（' + dev.site + '）' : ''),
    '🚦 ステータス ' + dev.status + ' → ' + kind,
    '🗓 ' + kind + '日　　' + Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy/MM/dd')
  ];
  if (stfStr_(p.memo)) L.push('📝 理由・備考 ' + stfStr_(p.memo));
  L.push('', '🙋 登録した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）',
         '🕘 登録日時　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
  if (kind === '紛失') L.push('', '⚠️ 見つかったときは、管理者が履歴画面からステータスを戻してください。');
  const mail = stfSend_(u, '【機器の' + kind + '】' + dev.kanriNo + ' ' + dev.name + '（' + dev.dept + '）',
                        L, dev.kanriNo, '（この内容で' + kind + 'を登録しました。控えとしてお送りしています）');

  stfLog_('ok', '🗑 ' + kind + ' ' + dev.kanriNo + ' ' + dev.name + '（' + dev.dept + '）by '
    + stfStr_(u['ユーザー名']) + '（' + stfStr_(p.userId) + '）　メール ' + mail.ok.length + '人');
  return { kanriNo: dev.kanriNo, name: dev.name, hid: r.hid, kind: kind, mail: mail };
}

/* =============================================================
 *  通知メール
 *    送る相手：故障通知と同じ管理者（smRecipients_）＋登録した本人（控え）
 *    止め方  ：NOTIFY_OFF（メールを全部止める）か MAIL_OFF（通知メールを止める）
 * ============================================================= */

function stfRecipients_(user) {
  const seen = {}, out = [];
  const add = function (a, me) {
    const k = stfStr_(a).toLowerCase();
    if (!k || seen[k] || !mailLooksOk_(a)) return;
    seen[k] = 1;
    out.push({ to: stfStr_(a), me: !!me });
  };
  add(user && user[STF_MAIL_COL], true);
  try { smRecipients_().forEach(function (a) { add(a, false); }); }
  catch (e) { try { mailRecipients_().forEach(function (a) { add(a, false); }); } catch (e2) {} }
  return out;
}

function stfNotifyIntro_(o) {
  const d = o.dev, u = o.user;
  const no = stfStr_(d['管理番号']);
  const L = [];
  L.push('🆕 医療機器が新しく登録されました（担当者メニュー）');
  L.push('');
  L.push('🏷 管理番号　' + no);
  L.push('🩺 機器名　　' + stfStr_(d['機器名']));
  L.push('🏭 メーカー　' + stfStr_(d['メーカー名']) + (o.newMaker ? '（このとき新しく追加）' : ''));
  L.push('🔤 型番　　　' + stfStr_(d['型番']));
  L.push('🔢 製造番号　' + stfStr_(d['製造番号']));
  L.push('🗂 機器区分　' + (o.cat ? stfStr_(o.cat['機器区分名']) : '未設定（わからない）→ 管理者が決めてください'));
  L.push('🏢 部署　　　' + stfStr_(d['部署名']) + '・' + stfStr_(d['保管場所名']) + (stfStr_(d['拠点']) ? '（' + stfStr_(d['拠点']) + '）' : ''));
  L.push('🗓 使用開始日 ' + o.start);
  if (stfStr_(d['資産番号'])) L.push('💴 資産番号　' + stfStr_(d['資産番号']));
  if (stfStr_(d['備考'])) L.push('📝 備考　　　' + stfStr_(d['備考']));
  L.push('📷 銘板の写真 ' + (o.photo === 'ok' ? 'あり（書類ボックスの「機器写真」）' : '保存できませんでした'));
  L.push('');
  L.push('🙋 登録した人　' + stfStr_(u['ユーザー名']) + '（' + stfStr_(u['部署名']) + '）');
  L.push('🕘 登録日時　　' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'));
  if (o.newMaker) { L.push(''); L.push('🏭 メーカーマスタに「' + o.newMaker + '」を追加しました。表記ゆれが無いか確かめてください。'); }
  if (!o.cat) { L.push(''); L.push('⚠️ 機器区分が未設定のため、点検表と点検期限がまだ出ません。マスタ管理の機器から決めてください。'); }

  const subject = '【機器の導入】' + no + ' ' + stfStr_(d['機器名']) + '（' + stfStr_(d['部署名']) + '）';
  return stfSend_(u, subject, L, no, '（この内容で登録しました。控えとしてお送りしています）');
}

// 管理者と本人（控え）へ1人ずつ送る。lines は本文の行、no はカルテへのリンク用
function stfSend_(u, subject, lines, no, meNote) {
  const res = { ok: [], ng: [], skipped: '' };
  if (ntfProp_('NOTIFY_OFF') === '1' || ntfProp_('MAIL_OFF') === '1') { res.skipped = '通知を止めているため送りませんでした'; return res; }
  let url = '';
  try { url = appUrl_(); } catch (e) { url = ''; }
  const withLink = url && no && ntfProp_('MAIL_NO_LINK') !== '1';
  const L = lines;
  const replyTo = stfStr_(ntfProp_('MAIL_REPLY_TO'));
  let left = Infinity;
  try { left = MailApp.getRemainingDailyQuota(); } catch (e) { /* 見られなくても送ってみる */ }

  stfRecipients_(u).forEach(function (r) {
    if (left <= 0) { res.ng.push(r.to + '（今日送れる数の上限）'); return; }
    const body = (r.me ? (meNote || '（控えとしてお送りしています）') + '\n\n' : '')
      + L.join('\n')
      + (withLink ? '\n\n▶ カルテで見る: ' + url + '?p=karte&id=' + encodeURIComponent(no) : '')
      + (typeof mailFooter_ === 'function' ? mailFooter_() : '');
    try {
      const m = { to: r.to, subject: (r.me ? '【控え】' : '') + subject, body: body,
                  name: (typeof MAIL_FROM_NAME !== 'undefined' ? MAIL_FROM_NAME : '医療機器DX台帳') };
      if (replyTo) m.replyTo = replyTo;
      MailApp.sendEmail(m);
      res.ok.push(r.to);
      left--;
    } catch (e) {
      res.ng.push(r.to + '（' + String(e && e.message || e).slice(0, 80) + '）');
    }
  });
  return res;
}

function stfLog_(level, msg) {
  try { Logger.log('[STAFF:' + level + '] ' + msg); } catch (e) {}
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName('__LOG');
    if (sh) sh.appendRow([new Date(), STF_LOG, level, msg]);
  } catch (e) { /* 書けなくても本筋には関係ない */ }
}

/* =============================================================
 *  はじめにやること（エディタから1回だけ）
 * ============================================================= */

function staffSetup() {
  const out = [];
  // 1. ユーザーマスタに「メールアドレス」の列
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.USR);
  if (!sh) throw new Error('ユーザーマスタのシートが見つかりません');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  if (head.indexOf(STF_MAIL_COL) >= 0) {
    out.push('✅ ユーザーマスタに「' + STF_MAIL_COL + '」の列があります');
  } else {
    // 「ユーザー名」のすぐ右に入れる（無ければ最後に）
    const at = head.indexOf('ユーザー名');
    if (at >= 0) {
      sh.insertColumnAfter(at + 1);
      sh.getRange(1, at + 2).setValue(STF_MAIL_COL);
    } else {
      sh.getRange(1, head.length + 1).setValue(STF_MAIL_COL);
    }
    out.push('🆕 ユーザーマスタに「' + STF_MAIL_COL + '」の列を足しました。担当者のアドレスを入れてください');
  }
  // 2. パスワード
  const staff = stfStr_(prop_('STAFF_PW')), insp = stfStr_(prop_('INSPECT_PW')), admin = stfStr_(prop_('ADMIN_PW'));
  if (!staff) out.push('⚠️ STAFF_PW がありません。スクリプトプロパティに入れてください（担当者で共通の1つ）');
  else if (staff === insp) out.push('⚠️ STAFF_PW が現場の点検パスワードと同じです。別のものにしてください');
  else if (staff === admin) out.push('⚠️ STAFF_PW が管理画面のパスワードと同じです。別のものにしてください');
  else out.push('✅ STAFF_PW が入っています');
  // 3. 採番
  try { out.push('🔢 次に振る管理番号：' + peekKanriNo()); } catch (e) { out.push('⚠️ 採番（numbering.gs）が見つかりません'); }
  // 4. 画面のURL
  try { out.push('🔗 担当者メニュー：' + appUrl_() + '?p=staff'); } catch (e) {}
  const msg = out.join('\n');
  Logger.log(msg);
  return msg;
}
