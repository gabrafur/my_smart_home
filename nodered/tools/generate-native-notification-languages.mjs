#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NOTIFICATION_LANGUAGES, NOTIFICATION_SUPPORTED_LANGUAGES } from "./notification-format.mjs";

export function nativeNotificationTemplate(languages = NOTIFICATION_LANGUAGES) {
  if (Object.values(languages).some((language) => !NOTIFICATION_SUPPORTED_LANGUAGES.includes(language))) {
    throw new TypeError("Unsupported native notification language");
  }
  return "{# Generated from NOTIFICATION_LANGUAGES by generate-native-notification-languages.mjs. #}\n" +
    `{%- set languages = ${JSON.stringify(languages, null, 2)} -%}\n` +
    "{%- macro notification_text(target, pt_br, en) -%}\n" +
    '  {{- en if languages.get(target, "pt-BR") == "en" else pt_br -}}\n' +
    "{%- endmacro -%}\n";
}

export const nativeNotificationTemplatePath =
  new URL("../../homeassistant/custom_templates/notification_languages.jinja", import.meta.url);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(nativeNotificationTemplatePath, nativeNotificationTemplate());
}
