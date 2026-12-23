import { IntlMessageFormat } from "intl-messageformat";
import type { HomeAssistant } from "../homeassistant-frontend/src/types";
import en from "./translations/en.json";
import fr from "./translations/fr.json";
import nl from "./translations/nl.json";

type Messages = Record<string, string>;

const flatten = (
  tree: object,
  prefix = "",
  result: Messages = {}
): Messages => {
  Object.entries(tree).forEach(([key, value]) => {
    if (typeof value === "string") {
      result[prefix + key] = value;
    } else {
      flatten(value, `${prefix}${key}.`, result);
    }
  });
  return result;
};

const MESSAGES: Record<string, Messages> = {
  en: flatten(en),
  fr: flatten(fr),
  nl: flatten(nl),
};

const formats = new Map<string, IntlMessageFormat>();

export type LocalizeParams = Record<string, string | number>;

export const localize = (
  hass: Pick<HomeAssistant, "language">,
  key: string,
  params?: LocalizeParams
): string => {
  const language = hass.language in MESSAGES ? hass.language : "en";
  const message = MESSAGES[language][key] ?? MESSAGES.en[key];
  if (message === undefined) {
    return key;
  }
  if (!params) {
    return message;
  }
  const cacheKey = `${language}:${key}`;
  let format = formats.get(cacheKey);
  if (!format) {
    format = new IntlMessageFormat(message, language);
    formats.set(cacheKey, format);
  }
  return format.format(params) as string;
};
