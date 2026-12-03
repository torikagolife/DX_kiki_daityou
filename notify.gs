/*** 医療機器DX台帳 ─ メール通知 *****************************************
 *  notify.gs
 *
 *  故障まわりの出来事と、その他報告だけをメールで知らせます。
 *  日々の点検（ACT002）は送りません。
 *
 *    ACT005 故障報告    🔧
 *    ACT006 故障出し    🛠
 *    ACT007 故障復帰    ✅
 *    ACT012 その他報告  💬（分類つき。ステータスは変わらない）
 *
 *  ───────────────────────────────────────────────
 *  スクリプトプロパティ（設定画面の「🛠 設定」から変えられる）
 *    MAIL_TO             送る相手のメールアドレス。カンマか改行で区切って並べる
 *                          例）tanaka@maker-example.co.jp, jimu@hospital-example.jp
 *                        1人ずつ別々のメールで送る（ほかの宛先は見えない）
 *                        月次サマリー・週1のお知らせ・担当者メニューの知らせも、この人たちに届く
 *    MAIL_REPLY_TO       （任意）返信を受ける先。空なら送信元（このスクリプトの持ち主）へ返る
 *    MAIL_NO_LINK        （任意）"1" を入れると、メール本文に管理画面へのリンクを入れない
 *                          院外の人しかいないときに。リンクを開いてもパスワードが無いと入れません
 *    MAIL_OFF            （任意）"1" を入れると、故障などの通知メールを止める
 *    NOTIFY_OFF          （任意）"1" を入れると、メールを全部止める（検証中や障害時の緊急停止用）
 *                          故障の通知・月次サマリー・週1のお知らせ・担当者メニューの知らせ、すべて
 *  ───────────────────────────────────────────────
 *
 *  ⚠️ ここが失敗しても、点検・故障報告の記録は必ず残ります。
 *     通知は「おまけ」として、呼び出し側で握りつぶす作りにしてあります。
 *
 *  ⚠️ メールの送信元は、このスクリプトの持ち主のアカウントです。
 *     1日に送れる数に上限があります（無料のGmailは宛先100件／日ほど）。
 *
 *  ほかのファイルから使われているもの
 *    notifyEvent_ … app.gs / action.gs（呼び出し口はこれ1つ）
 *    ntfProp_ / ntfCatIcon_ / mailRecipients_ / mailLooksOk_ / mailFooter_ / MAIL_FROM_NAME
 *      … summary.gs / weekly.gs / staff.gs / settings.gs
 **********************************************************************/

const NTF_DEDUP_SEC = 5 * 60;           // 同じ機器・同じ種類（・同じ分類）は5分間は1通だけ
const NTF_LOG_KIND  = 'MAIL';           // __LOG の種別

function ntfProp_(k) {
  return PropertiesService.getScriptProperties().getProperty(k) || '';
}

/* =============================================================
 *  本文の組み立て
 * ============================================================= */

// 通知する種類と、見出しの出しかた
const NTF_KINDS = {
  ACT005: { icon: '🔧', title: '故障報告',  lead: '故障の報告が入りました' },
  ACT006: { icon: '🛠', title: '故障出し',  lead: '修理に出しました' },
  ACT007: { icon: '✅', title: '故障復帰',  lead: '修理が終わって戻りました' },
  ACT012: { icon: '💬', title: 'その他報告', lead: '使えるけど気になることの報告です' },
};

// その他報告の分類のアイコン（app.gs の OTHER_KINDS から引く）
function ntfCatIcon_(name) {
  try {
    const k = otherKind_(name);
    return k ? k.icon : '';
  } catch (e) {
    return '';
  }
}

function ntfNow_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');
}

// 機器マスタから、通知に出す情報だけ拾う。引けなくても止めない
function ntfDevice_(kanriNo) {
  const out = { name: '', dept: '', loc: '', site: '', maker: '', model: '', status: '' };
  try {
    const r = findRow(SHEET.DEV, '管理番号', String(kanriNo), { fresh: true });
    if (!r) return out;
    out.name   = String(r['機器名'] || '');
    out.dept   = String(r['部署名'] || '');
    out.loc    = String(r['保管場所名'] || '');
    out.site   = String(r['拠点'] || '');
    out.maker  = String(r['メーカー名'] || '');
    out.model  = String(r['型番'] || '');
    out.status = String(r['ステータス'] || '');
  } catch (e) { /* 引けなくても通知は出す */ }
  return out;
}

function ntfUserName_(userId) {
  if (!userId) return '';
  try {
    const r = findRow(SHEET.USR, '職員番号', String(userId), { fresh: true });
    if (!r) return String(userId);
    const n = String(r['ユーザー名'] || '');
    const d = String(r['部署名'] || '');
    return d ? (n + '（' + d + '）') : n;
  } catch (e) {
    return String(userId);
  }
}

// 履歴画面のその1件へ飛ぶリンク
function ntfLink_(hid) {
  try {
    const base = appUrl_();
    if (!base) return '';
    return base + '?p=history' + (hid ? '&hid=' + encodeURIComponent(hid) : '');
  } catch (e) {
    return '';
  }
}

// opts.noLink : true なら管理画面へのリンクと、それに触れる行を出さない（院外向け）
// opts.dev    : 機器マスタから引いた値（呼ぶ側で引いてあれば使い回す）
function ntfBuildText_(kind, info, opts) {
  opts = opts || {};
  const k = NTF_KINDS[kind] || { icon: '📣', title: kind, lead: '' };
  const d = opts.dev || ntfDevice_(info.kanriNo);

  const lines = [];
  const cat = String(info.category || '').trim();
  if (cat) {
    // 例）💬 その他報告　📦 付属品・消耗品
    const ci = ntfCatIcon_(cat);
    lines.push(k.icon + ' ' + k.title + '　' + (ci ? ci + ' ' : '') + cat);
  } else {
    lines.push(k.icon + ' ' + k.title);
  }
  lines.push('');
  lines.push('🏷 ' + String(info.kanriNo || '') + '　' + (d.name || ''));

  const place = [d.site, d.dept, d.loc].filter(String).join(' / ');
  if (place) lines.push('📍 ' + place);
  if (d.maker || d.model) lines.push('🏭 ' + [d.maker, d.model].filter(String).join(' '));

  const who = ntfUserName_(info.userId);
  if (who) lines.push('🙋 ' + who);

  const body = String(info.text || '').trim();
  if (body) {
    lines.push('');
    lines.push('💬 ' + body);
  }
  const memo = String(info.memo || '').trim();
  if (memo) lines.push('📝 ' + memo);

  lines.push('');
  if (d.status) lines.push('🚦 いまのステータス : ' + d.status);
  lines.push('🕘 ' + ntfNow_());

  const url = opts.noLink ? '' : ntfLink_(info.hid);

  if (url && (kind === 'ACT005' || kind === 'ACT012')) {
    lines.push('📎 写真や取説は、下のリンクから書類ボックスで見られます');
  }

  if (url) {
    lines.push('');
    lines.push('▶ ' + url);
  }
  return lines.join('\n');
}

/* =============================================================
 *  メール
 * ============================================================= */

const MAIL_FROM_NAME = '医療機器DX台帳';

// 送る相手の一覧。カンマ・読点・空白・改行のどれで区切ってもよい。重複は1つ、大文字小文字は区別しない
function mailRecipients_() {
  const seen = {};
  return String(ntfProp_('MAIL_TO'))
    .split(/[\s,、，;；]+/)
    .map(function (x) { return x.trim(); })
    .filter(function (x) {
      if (!x) return false;
      const k = x.toLowerCase();
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    });
}

// ざっくりした書式チェック（打ち間違いを先に弾いて、ログで分かるようにする）
function mailLooksOk_(addr) {
  return /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(addr);
}

// 件名。例）【故障報告】A1403 汎用輸液ポンプ ／ 【その他報告・付属品・消耗品】A1403 汎用輸液ポンプ
function mailSubject_(kind, info, dev) {
  const k = NTF_KINDS[kind] || { title: kind };
  const cat = String(info.category || '').trim();
  const head = '【' + k.title + (cat ? '・' + cat : '') + '】';
  return head + String(info.kanriNo || '') + (dev && dev.name ? ' ' + dev.name : '');
}

function mailFooter_() {
  return '\n\n――――――――――――――\n'
       + 'このメールは「医療機器DX台帳」から自動で送っています。\n'
       + '心当たりがない場合は、病院の医療機器管理担当までご連絡ください。';
}

/**
 * メールを送る。1人ずつ別々に送る（ほかの宛先が見えないように）。
 * 1人でも届けば成功として返し、送れなかった人は __LOG に残す。
 * 誰にも送れなかったときだけ例外にする。
 * @return {{ok: string[], ng: Object[]}}
 */
function mailSendText_(subject, text) {
  const to = mailRecipients_();
  if (!to.length) throw new Error('MAIL_TO（送る相手）が設定されていません');

  const replyTo = ntfProp_('MAIL_REPLY_TO').trim();
  const body = String(text) + mailFooter_();
  const ok = [], ng = [];

  // 残り送信数を先に見ておく（足りない分は送らずに記録する）
  let left = Infinity;
  try { left = MailApp.getRemainingDailyQuota(); } catch (e) { /* 見られなくても送ってみる */ }

  to.forEach(function (addr) {
    if (!mailLooksOk_(addr)) {
      ng.push({ id: addr, why: 'メールアドレスの形になっていません' });
      return;
    }
    if (left <= 0) {
      ng.push({ id: addr, why: '今日送れる数の上限に達しました（明日になれば戻ります）' });
      return;
    }
    try {
      const o = { to: addr, subject: subject, body: body, name: MAIL_FROM_NAME };
      if (replyTo) o.replyTo = replyTo;
      MailApp.sendEmail(o);
      ok.push(addr);
      left--;
    } catch (e) {
      ng.push({ id: addr, why: (e && e.message ? e.message : String(e)).slice(0, 200) });
    }
  });

  ng.forEach(function (x) {
    ntfLog_('ng', '送れなかった : ' + x.id + ' ' + x.why);
  });

  if (!ok.length) {
    throw new Error('誰にもメールを送れませんでした\n' + ng.map(function (x) {
      return '  ' + x.id + ' : ' + x.why;
    }).join('\n'));
  }
  return { ok: ok, ng: ng };
}

/* =============================================================
 *  呼び出し口
 *    呼ぶ側はこれ1つだけ。失敗しても例外は外に出しません。
 * ============================================================= */

/**
 * @param {string} kind  'ACT005' / 'ACT006' / 'ACT007' / 'ACT012'
 * @param {Object} info  { kanriNo, hid, userId, text, memo, category }
 * @return {boolean} 送れたら true（送らなかった・失敗したときは false）
 */
function notifyEvent_(kind, info) {
  try {
    if (ntfProp_('NOTIFY_OFF') === '1') return false;   // 緊急停止（メールを全部止める）
    if (ntfProp_('MAIL_OFF') === '1') return false;     // 故障などの通知メールだけ止める
    if (!NTF_KINDS[kind]) return false;                 // 点検などは通さない
    if (!info || !info.kanriNo) return false;

    if (!mailRecipients_().length) {
      ntfLog_('ng', kind + ' ' + info.kanriNo + ' 送る相手が設定されていません（MAIL_TO）');
      return false;
    }

    // 同じ機器・同じ種類の連打を抑える（現場が不安で2度押すことがある）
    const cache = CacheService.getScriptCache();
    // その他報告は、同じ機器でも分類が違えば別の話なので両方通す
    const key = 'ntfsent_' + kind + '_' + String(info.kanriNo)
              + (info.category ? '_' + String(info.category) : '');
    if (cache.get(key)) {
      ntfLog_('skip', kind + ' ' + info.kanriNo + ' 直前に送信済みのため省略');
      return false;
    }

    const dev = ntfDevice_(info.kanriNo);
    const text = ntfBuildText_(kind, info, { dev: dev, noLink: ntfProp_('MAIL_NO_LINK') === '1' });
    const r = mailSendText_(mailSubject_(kind, info, dev), text);
    ntfLog_('ok', kind + ' ' + info.kanriNo + ' メール ' + r.ok.length + '人'
                  + (r.ng.length ? '（送れなかった ' + r.ng.length + '人）' : ''));

    // 届いたら連打抑制をかける（全滅なら次の押し直しで再挑戦できるように）
    cache.put(key, '1', NTF_DEDUP_SEC);
    return true;

  } catch (e) {
    // ここで握りつぶすのが肝心。通知のせいで故障報告が失敗したら本末転倒
    ntfLog_('ng', kind + ' ' + (info && info.kanriNo) + ' ' + (e && e.message ? e.message : e));
    return false;
  }
}

/* ---------- 記録 ---------- */

// __LOG シートがあれば1行足す。無ければ実行ログだけに出す
function ntfLog_(level, message) {
  try {
    Logger.log('[' + NTF_LOG_KIND + ':' + level + '] ' + message);
  } catch (e) { /* 気にしない */ }
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName('__LOG');
    if (sh) sh.appendRow([new Date(), NTF_LOG_KIND, level, message]);
  } catch (e) { /* 書けなくても通知の本筋には関係ない */ }
}

/* =============================================================
 *  動作確認（エディタから）
 * ============================================================= */

function mailCheckText_() {
  const log = [];
  const to = mailRecipients_();
  if (to.length) {
    log.push('メールの相手 MAIL_TO : ' + to.length + ' 人（1人ずつ別々のメール）');
    to.forEach(function (a) {
      log.push('  ・' + a + (mailLooksOk_(a) ? '' : '　★アドレスの形になっていません★'));
    });
  } else {
    log.push('メールの相手 MAIL_TO : なし（メールは送りません）');
  }
  log.push('  返信先 MAIL_REPLY_TO : ' + (ntfProp_('MAIL_REPLY_TO') || '（空 → 送信元へ返る）'));
  log.push('  リンク MAIL_NO_LINK  : ' + (ntfProp_('MAIL_NO_LINK') === '1' ? '入れない' : '入れる'));
  log.push('  停止   MAIL_OFF      : ' + (ntfProp_('MAIL_OFF') === '1' ? 'オン（故障などの通知を送りません）' : 'オフ'));
  log.push('  停止   NOTIFY_OFF    : ' + (ntfProp_('NOTIFY_OFF') === '1' ? 'オン（メールを全部送りません）' : 'オフ'));
  try {
    log.push('  今日あと送れる数     : ' + MailApp.getRemainingDailyQuota() + ' 件');
  } catch (e) {
    log.push('  今日あと送れる数     : 確認できませんでした（メール送信の許可がまだかもしれません）');
  }
  return log.join('\n');
}

// ① メールの設定だけ確認する（送りません）
function mailCheck() {
  Logger.log(mailCheckText_());
}

// ② MAIL_TO の全員へテストメールを1通送る
function mailSendTest() {
  try {
    const r = mailSendText_('【テスト】医療機器DX台帳の通知テスト',
      '🧪 医療機器DX台帳のテスト送信です。\n'
      + 'これが届いていれば、メール通知の準備は整っています。\n'
      + '🕘 ' + ntfNow_());
    Logger.log(mailResultText_(r));
  } catch (e) {
    Logger.log('✖ ' + e.message);
  }
}

// ③ 本番と同じ件名・本文でメールを送ってみる（機器マスタの1台目を使います）
function mailPreviewTest() {
  let no = 'A0001';
  try {
    const d = getTable(SHEET.DEV, { fresh: true }).rows[0];
    if (d) no = String(d['管理番号']);
  } catch (e) { /* 既定のまま */ }

  const info = { kanriNo: no, hid: 'HIS9999', userId: '',
                 text: '（テスト）カフの加圧が安定しない', memo: '' };
  const dev = ntfDevice_(no);
  const subject = mailSubject_('ACT005', info, dev);
  const text = ntfBuildText_('ACT005', info, { dev: dev, noLink: ntfProp_('MAIL_NO_LINK') === '1' });
  Logger.log('--- 件名 ---\n' + subject + '\n--- 本文 ---\n' + text + mailFooter_());

  try {
    Logger.log('\n' + mailResultText_(mailSendText_(subject, text)));
  } catch (e) {
    Logger.log('\n✖ ' + e.message);
  }
}

function mailResultText_(r) {
  const log = ['✅ 送った : ' + r.ok.length + ' 人'];
  r.ok.forEach(function (a) { log.push('    ' + a); });
  if (r.ng.length) {
    log.push('✖ 送れなかった : ' + r.ng.length + ' 人');
    r.ng.forEach(function (x) { log.push('    ' + x.id + ' : ' + x.why); });
  }
  log.push('※「送った」はGoogleが受け付けたという意味です。迷惑メールに入っていないか、相手にも確認してください');
  return log.join('\n');
}
