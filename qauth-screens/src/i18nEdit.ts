/**
 * Words of the Edit dialog and the On/off switch for API keys and personal tokens
 * (EXA-1083). Merged into i18n.ts; English and Arabic keys are paired (the tests check it).
 */
export const keyEditEn = {
  "kedit.edit": "Edit", "kedit.title": "Edit {name}", "kedit.secret": "The secret stays the same: {prefix}…",
  "kedit.perms": "What it can do", "kedit.save": "Save changes",
  "kedit.ends": "Ends", "kedit.end.keep": "Keep: {date}", "kedit.end.keepNever": "Keep: never ends", "kedit.end.date": "Choose a day", "kedit.end.none": "Never ends",
  "kedit.endDay": "End day", "kedit.endPast": "Choose a day in the future.", "kedit.endOver": "It has ended. An ended key or token is never extended: make a new one.",
  "kedit.addsTitle": "This gives more access", "kedit.adds": "You add: {items}.", "kedit.addsLater": "You move the end date later.", "kedit.addsNever": "You take the end date away.",
  "kedit.addsTail": "When you save, qAuth asks you to confirm it's you.",
  "kedit.removesTitle": "This takes access away", "kedit.removes": "You remove: {items}.", "kedit.removesEarlier": "You move the end date earlier.", "kedit.removesTail": "It applies on the next use, and needs no confirm.",
  "kedit.keepOne": "Keep at least one permission, or revoke it instead.",
  "kedit.disabledNote": "It is switched off. Saving changes does not switch it on.",
  "kedit.state.off": "Switched off", "kedit.off": "Switch off", "kedit.on": "Switch on",
  "kedit.offTitle": "Switch off {name}?", "kedit.offBody": "It is refused on every use until you switch it on. Its secret, permissions and end date stay as they are.",
  "kedit.onTitle": "Switch on {name}?", "kedit.onBody": "Whoever holds its secret can use it again, with the permissions it has now, until its end date. Switch it on only if you know where the secret is.",
  "kedit.onPaused": "The system paused it too. Switching it on does not resume it.",
  "kedit.mineOnly": "Editing and switching off are in qAuth's own My account.",
  "kedit.err.expired": "It has ended, so its end date can't be moved. Make a new one.",
} as const;

export const keyEditAr = {
  "kedit.edit": "تعديل", "kedit.title": "تعديل {name}", "kedit.secret": "يبقى السرّ كما هو: {prefix}…",
  "kedit.perms": "ما يستطيع فعله", "kedit.save": "حفظ التغييرات",
  "kedit.ends": "ينتهي", "kedit.end.keep": "إبقاء: {date}", "kedit.end.keepNever": "إبقاء: لا ينتهي", "kedit.end.date": "اختيار يوم", "kedit.end.none": "لا ينتهي",
  "kedit.endDay": "يوم الانتهاء", "kedit.endPast": "اختر يومًا في المستقبل.", "kedit.endOver": "انتهى. لا يُمدَّد مفتاح أو رمز منتهٍ: أنشئ واحدًا جديدًا.",
  "kedit.addsTitle": "هذا يمنح وصولًا أكثر", "kedit.adds": "تضيف: {items}.", "kedit.addsLater": "تؤخّر تاريخ الانتهاء.", "kedit.addsNever": "تزيل تاريخ الانتهاء.",
  "kedit.addsTail": "عند الحفظ يطلب منك qAuth تأكيد أنك أنت.",
  "kedit.removesTitle": "هذا يسحب وصولًا", "kedit.removes": "تزيل: {items}.", "kedit.removesEarlier": "تقدّم تاريخ الانتهاء.", "kedit.removesTail": "يسري عند الاستخدام التالي ولا يحتاج إلى تأكيد.",
  "kedit.keepOne": "أبقِ صلاحية واحدة على الأقل، أو ألغِه بدلًا من ذلك.",
  "kedit.disabledNote": "هو متوقف. حفظ التغييرات لا يشغّله.",
  "kedit.state.off": "متوقف", "kedit.off": "إيقاف", "kedit.on": "تشغيل",
  "kedit.offTitle": "هل توقف {name}؟", "kedit.offBody": "يُرفض عند كل استخدام إلى أن تشغّله. يبقى سرّه وصلاحياته وتاريخ انتهائه كما هي.",
  "kedit.onTitle": "هل تشغّل {name}؟", "kedit.onBody": "كل من يملك سرّه يستطيع استخدامه من جديد، بالصلاحيات التي فيه الآن حتى تاريخ انتهائه. شغّله فقط إن كنت تعرف أين السرّ.",
  "kedit.onPaused": "أوقفه النظام مؤقتًا أيضًا. تشغيله لا يستأنفه.",
  "kedit.mineOnly": "التعديل والإيقاف في صفحة حسابي الخاصة بـ qAuth.",
  "kedit.err.expired": "انتهى، فلا يمكن تحريك تاريخ انتهائه. أنشئ واحدًا جديدًا.",
} as const;
