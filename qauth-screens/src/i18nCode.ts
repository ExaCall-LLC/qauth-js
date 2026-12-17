/**
 * Words of the code window (CodeStep, screens 0.29.0, qAuth EXA-1384).
 * Merged into i18n.ts; English and Arabic keys are paired (the tests check it).
 *
 * `{to}` and `{purpose}` are text of another script and direction (an address, a number, the app's own words): each
 * sits between U+2068 and U+2069 (a first-strong isolate), so the full stop or colon around it stays where the
 * sentence puts it and does not jump to the other side of it.
 */
export const codeStepEn = {
  "codeStep.title": "Confirm with a code",
  "codeStep.for": "For: \u2068{purpose}\u2069",
  "codeStep.sending": "Sending the code…",
  "codeStep.sent": "We sent a code to \u2068{to}\u2069.",
  "codeStep.expires": "It works once, for {m} minutes.",
  "codeStep.code": "Code",
  "codeStep.confirm": "Confirm",
  "codeStep.again": "Send again",
  "codeStep.againIn": "Send again in {s} s",
  "codeStep.newCode": "Send a new code",
  "codeStep.tries.zero": "That code is not right. No tries left.",
  "codeStep.tries.one": "That code is not right. 1 try left.",
  "codeStep.tries.two": "That code is not right. 2 tries left.",
  "codeStep.tries.few": "That code is not right. {n} tries left.",
  "codeStep.tries.many": "That code is not right. {n} tries left.",
  "codeStep.tries.other": "That code is not right. {n} tries left.",
  "codeStep.tooMany": "Too many wrong tries. Ask for a new code.",
  "codeStep.expired": "This code has expired. Ask for a new one.",
  "codeStep.gone": "This code no longer works. Ask for a new one.",
  "codeStep.slow": "Wait a moment, then try again.",
  "codeStep.slowIn": "Wait {s} s, then try again.",
  "codeStep.noWayEmail": "We have no verified email address to send a code to.",
  "codeStep.noWayPhone": "We have no confirmed phone number to send a code to.",
  "codeStep.sendFailed": "The code could not be sent. Try again in a few minutes.",
  "codeStep.checkFailed": "We could not check the code. Try again.",
  "codeStep.done": "Confirmed.",
  "codeStep.close": "Close",
};

export const codeStepAr: typeof codeStepEn = {
  "codeStep.title": "أكّد برمز",
  "codeStep.for": "الغرض: \u2068{purpose}\u2069",
  "codeStep.sending": "جارٍ إرسال الرمز…",
  "codeStep.sent": "أرسلنا رمزًا إلى \u2068{to}\u2069.",
  "codeStep.expires": "يعمل مرة واحدة لمدة {m} دقيقة.",
  "codeStep.code": "الرمز",
  "codeStep.confirm": "تأكيد",
  "codeStep.again": "أعد الإرسال",
  "codeStep.againIn": "أعد الإرسال بعد {s} ث",
  "codeStep.newCode": "أرسل رمزًا جديدًا",
  "codeStep.tries.zero": "الرمز غير صحيح. لم تبقَ محاولات.",
  "codeStep.tries.one": "الرمز غير صحيح. بقيت محاولة واحدة.",
  "codeStep.tries.two": "الرمز غير صحيح. بقيت محاولتان.",
  "codeStep.tries.few": "الرمز غير صحيح. بقيت {n} محاولات.",
  "codeStep.tries.many": "الرمز غير صحيح. بقيت {n} محاولة.",
  "codeStep.tries.other": "الرمز غير صحيح. بقيت {n} محاولة.",
  "codeStep.tooMany": "أخطأت مرات كثيرة. اطلب رمزًا جديدًا.",
  "codeStep.expired": "انتهت صلاحية هذا الرمز. اطلب رمزًا جديدًا.",
  "codeStep.gone": "لم يعد هذا الرمز صالحًا. اطلب رمزًا جديدًا.",
  "codeStep.slow": "انتظر قليلًا ثم حاول مرة أخرى.",
  "codeStep.slowIn": "انتظر {s} ث ثم حاول مرة أخرى.",
  "codeStep.noWayEmail": "ليس لدينا بريد إلكتروني موثّق لإرسال رمز إليه.",
  "codeStep.noWayPhone": "ليس لدينا رقم هاتف مؤكَّد لإرسال رمز إليه.",
  "codeStep.sendFailed": "تعذّر إرسال الرمز. حاول مرة أخرى بعد دقائق.",
  "codeStep.checkFailed": "تعذّر التحقق من الرمز. حاول مرة أخرى.",
  "codeStep.done": "تم التأكيد.",
  "codeStep.close": "إغلاق",
};
