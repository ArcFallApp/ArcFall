// Maps a settings command's refusal (Rust writes it in English) to a text in the interface
// language. Named groups in a pattern fill the same-named {placeholders} of the translation; the
// system's own detail after "…: " (already in the Windows language) is kept as {detail}.
// Unknown texts return null: the caller then shows the raw text. Keep in step with the Rust
// messages listed in settingsErrorMessage.test.ts.

const RULES: Array<[RegExp, string]> = [
  [/^The profile name is empty\./, "settings.errors.nameEmpty"],
  [/^The profile name is longer than (?<n>\d+) characters\./, "settings.errors.nameTooLong"],
  [/^The profile name contains control or invisible characters\./, "settings.errors.nameInvisible"],
  [/^The Default profile cannot be renamed\./, "settings.errors.defaultRename"],
  [/^The Default profile cannot be deleted\./, "settings.errors.defaultDelete"],
  [/^There can be at most (?<n>\d+) profiles/, "settings.errors.profileLimit"],
  [/^(profile not found|Unknown profile\.)$/, "settings.errors.profileNotFound"],
  // commands/download_commands.rs retry_with_browser_cookies_impl
  [/^Choose a browser for cookies first\./, "settings.errors.chooseBrowser"],
  // Smart Mode rules (settings/url_rules.rs)
  [/^The pattern is empty\./, "settings.errors.rulePatternEmpty"],
  [/^The pattern is too long\./, "settings.errors.rulePatternTooLong"],
  [/^The label is too long\./, "settings.errors.ruleLabelTooLong"],
  [/^This is not a valid regular expression\./, "settings.errors.ruleBadRegex"],
  [/^This regular expression is too complex\./, "settings.errors.ruleRegexTooComplex"],
  [/^This pattern is already in the list\./, "settings.errors.ruleDuplicate"],
  [/^There can be at most (?<n>\d+) rules/, "settings.errors.ruleLimit"],
  [/^rule not found$/, "settings.errors.ruleNotFound"],
  [/^Subtitle languages must be codes/, "settings.errors.subLangs"],
  [/^The audio language must be a language code/, "settings.errors.audioLanguage"],
  [/^The video password must be at most (?<n>\d+) characters/, "settings.errors.videoPassword"],
  // Secrets (settings/model.rs validate_secret, settings/secrets.rs)
  [/^The user name must be at most (?<n>\d+) characters/, "settings.errors.username"],
  [/^The password must be at most (?<n>\d+) characters/, "settings.errors.password"],
  [/^A saved secret of this profile could not be opened/, "settings.errors.secretUnreadable"],
  [/^The saved secrets come from a newer ArcFall/, "settings.errors.secretsNewer"],
  [/^The saved secrets could not be read and cannot be changed/, "settings.errors.secretsBlocked"],
  [/^The secrets could not be saved\./, "settings.errors.secretsSave"],
  [/^The speed limit must be a number/, "settings.errors.rateLimit"],
  [/^The proxy must look like/, "settings.errors.proxy"],
  [/^A SponsorBlock category cannot be both removed and marked\./, "settings.errors.sponsorBlockBoth"],
  // Expert level (Ayarlar 3a)
  [/^The format order must be/, "settings.errors.formatSort"],
  [/^The SponsorBlock server must be/, "settings.errors.sponsorBlockApi"],
  [/^The user agent must be at most (?<n>\d+) characters/, "settings.errors.userAgent"],
  // Dangerous rows and headers (Ayarlar 3b-2: settings/danger.rs, commands/danger_commands.rs)
  [/^The command must be at most \d+ characters/, "settings.errors.command"],
  [/^The postprocessor arguments must look like/, "settings.errors.postprocessorArgs"],
  [/^The raw arguments must be at most/, "settings.errors.rawArgsLimit"],
  [/^The raw arguments cannot be split: a quote is not closed\./, "settings.errors.rawArgsQuote"],
  [/^Write each raw argument as --name or --name=value: (?<part>.*)$/s, "settings.errors.rawArgsShape"],
  [/^ArcFall does not allow (?<blocked>--[a-z0-9-]+(?: \(--[a-z0-9-]+\))?) in the raw arguments\./, "settings.errors.rawArgsBlocked"],
  [/^Each header must be one line Name: Value/, "settings.errors.headers"],
  [/^The extractor arguments must look like/, "settings.errors.extractorArgs"],
  // The general update never writes a dangerous value (the UI never sends one there).
  [/^(noCheckCertificates must be true or false\.|\w+ is set through its confirmation\.)$/, "settings.errors.dangerConfirmOnly"],
  [/^Another confirmation is already open\./, "settings.errors.anotherConfirm"],
  [/^This import does not have that setting\./, "settings.errors.importNoSetting"],
  [/^Simultaneous downloads must be (?<min>\d+)–(?<max>\d+)\./, "settings.errors.maxConcurrent"],
  [/^This import is no longer waiting/, "settings.errors.importGone"],
  [/^This import waited too long/, "settings.errors.importExpired"],
  [/^Choose at least one profile to export\./, "settings.errors.exportNone"],
  [/^Could not open the file: (?<detail>.*)$/s, "settings.errors.fileOpen"],
  [/^Could not read the file: (?<detail>.*)$/s, "settings.errors.fileRead"],
  [/^The file is too large to be an ArcFall profile file\./, "settings.errors.fileTooLarge"],
  [/^This is not an ArcFall profile file\./, "settings.errors.notProfileFile"],
  [/^This profile file is from a different ArcFall version/, "settings.errors.otherVersion"],
  [/^The file has no profiles\./, "settings.errors.fileNoProfiles"],
  [/^The file has more than (?<n>\d+) profiles\./, "settings.errors.fileTooMany"],
  [/^The file has no profile with a usable name\./, "settings.errors.fileNoUsableName"],
  [/^Could not save the settings: (?<detail>.*)$/s, "settings.errors.saveSettings"],
  [/^Could not use the chosen file: (?<detail>.*)$/s, "settings.errors.chosenFile"],
  [/^Could not save the file: (?<detail>.*)$/s, "settings.errors.saveFile"],
  [/^path_not_from_dialog_selection$/, "settings.errors.folderNotPicked"],
  // Before the general "Invalid …" rule: "Invalid file folder: sensitive directory is blocked."
  [/^(System root directories|Sensitive directories) are not allowed|sensitive directory is blocked/, "settings.errors.sensitiveFolder"],
  [/^Invalid (file|file folder|output directory)[:.]/, "settings.errors.invalidPath"]
];

export function settingsErrorMessage(raw: string, translate: (key: string) => string): string | null {
  for (const [pattern, key] of RULES) {
    const match = pattern.exec(raw);
    if (!match) continue;
    let text = translate(key);
    for (const [name, value] of Object.entries(match.groups ?? {})) {
      text = text.split(`{${name}}`).join(value ?? "");
    }
    return text;
  }
  return null;
}
