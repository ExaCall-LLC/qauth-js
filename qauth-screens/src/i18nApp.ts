/**
 * Words of OrgMembers inside an app (screens 0.22.0, qAuth EXA-1072): the app's people with access,
 * the others in the organization, giving access, removing from the app (not the organization).
 * Merged into i18n.ts; English and Arabic keys are paired (the tests check it).
 */
export const appPeopleEn = {
  "app.thisApp": "this app", "app.thisOrg": "your organization",
  "app.with": "With access", "app.others": "Others in {org}",
  "app.noneWith": "Nobody has access to this app yet.", "app.noneOthers": "Everyone in {org} already has access.",
  "app.giveAccess": "Give access",
  "app.accessGiven": "{name} can now use {app}.",
  "app.removeFromApp": "Remove from {app}", "app.removeFromOrg": "Remove from organization",
  "app.removeTitle": "Remove {name} from {app}?",
  "app.removeBody": "{name} loses access to {app} and the roles held in it. They stay in {org} and keep their access to other apps.",
  "app.removeConfirm": "Remove", "app.removed": "{name} was removed from {app}.",
  "app.inviteHint": "Someone new gets an invitation. Someone already in {org} gets access to {app} and the roles you pick, and is told by email; no invitation is sent.",
  "app.invite.given": "{email} is already in your organization. They now have access to {app}.",
  "app.invite.givenTold": "{email} is already in your organization. They now have access to {app} and were told by email.",
  "app.invite.alreadyHad": "{email} already had access to {app}. Their roles were updated.",
} as const;

export const appPeopleAr = {
  "app.thisApp": "هذا التطبيق", "app.thisOrg": "مؤسستك",
  "app.with": "لديهم حق الوصول", "app.others": "آخرون في {org}",
  "app.noneWith": "لا أحد لديه حق الوصول إلى هذا التطبيق بعد.", "app.noneOthers": "كل من في {org} لديه حق الوصول بالفعل.",
  "app.giveAccess": "منح حق الوصول",
  "app.accessGiven": "يستطيع {name} الآن استخدام {app}.",
  "app.removeFromApp": "إزالة من {app}", "app.removeFromOrg": "إزالة من المؤسسة",
  "app.removeTitle": "هل تزيل {name} من {app}؟",
  "app.removeBody": "يفقد {name} حق الوصول إلى {app} والأدوار التي يحملها فيه. ويبقى في {org} ويحتفظ بوصوله إلى التطبيقات الأخرى.",
  "app.removeConfirm": "إزالة", "app.removed": "أُزيل {name} من {app}.",
  "app.inviteHint": "الشخص الجديد تصله دعوة. ومن هو في {org} بالفعل يحصل على حق الوصول إلى {app} وعلى الأدوار التي تختارها، ويُبلَّغ بالبريد الإلكتروني؛ ولا تُرسل دعوة.",
  "app.invite.given": "{email} موجود في مؤسستك بالفعل. أصبح لديه الآن حق الوصول إلى {app}.",
  "app.invite.givenTold": "{email} موجود في مؤسستك بالفعل. أصبح لديه الآن حق الوصول إلى {app} وتم إبلاغه بالبريد الإلكتروني.",
  "app.invite.alreadyHad": "كان لدى {email} حق الوصول إلى {app} بالفعل. تم تحديث أدواره.",
} as const;
