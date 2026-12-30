import { describe, expect, it } from "vitest";
import { settingsErrorMessage } from "./settingsErrorMessage";
import { translations } from "../i18n/translations";

const turkish = (key: string) => translations.turkish[key] ?? key;
const english = (key: string) => translations.english[key] ?? key;

// The refusals the settings commands return, word for word as Rust writes them
// (settings/model.rs, settings/store.rs, settings/transfer.rs, commands/settings_commands.rs,
// store_service.rs, security/download_policy.rs).
const RUST_TEXTS = [
  "The profile name is empty.",
  "The profile name is longer than 40 characters.",
  "The profile name contains control or invisible characters.",
  "The Default profile cannot be renamed.",
  "The Default profile cannot be deleted.",
  "There can be at most 100 profiles; delete one first.",
  "profile not found",
  "Unknown profile.",
  "Subtitle languages must be codes separated by commas, for example tr,en (or all).",
  "The audio language must be a language code, for example tr or en-US.",
  "The video password must be at most 256 characters, on one line.",
  "The speed limit must be a number with K, M or G, for example 2M.",
  "The proxy must look like http://host:port or socks5://host:port. In a user name or password, write @ as %40 and / as %2F.",
  "A SponsorBlock category cannot be both removed and marked.",
  "Simultaneous downloads must be 1–5.",
  "This import is no longer waiting; pick the file again.",
  "This import waited too long; pick the file again.",
  "Choose at least one profile to export.",
  "Could not open the file: Access is denied. (os error 5)",
  "Could not read the file: Access is denied. (os error 5)",
  "The file is too large to be an ArcFall profile file.",
  "This is not an ArcFall profile file.",
  "This profile file is from a different ArcFall version and cannot be read.",
  "The file has no profiles.",
  "The file has more than 50 profiles.",
  "The file has no profile with a usable name.",
  "Could not save the settings: Access is denied. (os error 5)",
  "Could not use the chosen file: bad path",
  "Could not save the file: Access is denied. (os error 5)",
  "path_not_from_dialog_selection",
  "Choose a browser for cookies first.",
  "System root directories are not allowed as output.",
  "Sensitive directories are not allowed as output.",
  "Invalid file folder: sensitive directory is blocked.",
  "Invalid file: no file name.",
  "Invalid output directory: value is empty.",
  // Smart Mode rules (settings/url_rules.rs)
  "The pattern is empty.",
  "The pattern is too long.",
  "The label is too long.",
  "This is not a valid regular expression.",
  "This regular expression is too complex.",
  "This pattern is already in the list.",
  "There can be at most 100 rules; delete one first.",
  "rule not found",
  // Expert level (Ayarlar 3a)
  "The format order must be yt-dlp sort fields separated by commas, for example res,vcodec:h264,+size.",
  "The SponsorBlock server must be an https:// address without a user name or password, at most 256 characters.",
  "The user agent must be at most 512 characters, on one line, in plain Latin letters, digits and symbols.",
  // Dangerous rows and headers (Ayarlar 3b-2: settings/danger.rs, commands/danger_commands.rs,
  // settings/model.rs, commands/settings_commands.rs)
  "The command must be at most 1024 characters, on one line.",
  "The postprocessor arguments must look like Name:arguments, at most 1024 characters, on one line.",
  "The raw arguments must be at most 1024 characters and 32 parts, on one line.",
  "The raw arguments cannot be split: a quote is not closed.",
  "Write each raw argument as --name or --name=value: -f",
  "ArcFall does not allow --exec in the raw arguments.",
  "Each header must be one line Name: Value: at most 20 headers, names up to 64 letters, digits or !#$%&'*+-.^_`|~, values up to 2048 characters.",
  "The extractor arguments must look like name:key=value, at most 1024 characters, on one line.",
  "noCheckCertificates must be true or false.",
  "execAfter is set through its confirmation.",
  "Another confirmation is already open.",
  "This import does not have that setting.",
  // Secrets (Ayarlar 3b-1: settings/model.rs validate_secret, settings/secrets.rs)
  "The user name must be at most 256 characters, on one line.",
  "The password must be at most 256 characters, on one line.",
  "A saved secret of this profile could not be opened on this computer. Enter it again in Settings.",
  "The saved secrets come from a newer ArcFall and cannot be changed.",
  "The saved secrets could not be read and cannot be changed now. Restart ArcFall.",
  "The secrets could not be saved."
];

describe("settingsErrorMessage", () => {
  it("tells the user name, the password and the video password apart", () => {
    const texts = [
      "The video password must be at most 256 characters, on one line.",
      "The user name must be at most 256 characters, on one line.",
      "The password must be at most 256 characters, on one line."
    ].map(raw => settingsErrorMessage(raw, turkish));
    expect(new Set(texts).size).toBe(3);
    for (const text of texts) expect(text).toContain("256");
  });

  it("gives every known refusal a Turkish text with no English left in it", () => {
    for (const raw of RUST_TEXTS) {
      const text = settingsErrorMessage(raw, turkish);
      expect(text, raw).not.toBeNull();
      expect(text, raw).not.toBe(raw);
      expect(text, raw).not.toMatch(/settings\.errors\.|\{\w+\}/);
    }
  });

  it("has an English text for every key too", () => {
    for (const raw of RUST_TEXTS) {
      expect(settingsErrorMessage(raw, english), raw).not.toMatch(/settings\.errors\.|\{\w+\}/);
    }
  });

  it("carries the numbers and the system's own detail into the text", () => {
    expect(settingsErrorMessage("The profile name is longer than 40 characters.", turkish)).toContain("40");
    expect(settingsErrorMessage("There can be at most 100 profiles; delete one first.", turkish)).toContain("100");
    const range = settingsErrorMessage("Simultaneous downloads must be 1–5.", turkish)!;
    expect(range).toContain("1");
    expect(range).toContain("5");
    expect(settingsErrorMessage("There can be at most 100 rules; delete one first.", turkish)).toContain("100");
    expect(settingsErrorMessage("Could not save the settings: Erişim engellendi. (os error 5)", turkish)).toContain(
      "Erişim engellendi. (os error 5)"
    );
  });

  it("names the refused raw argument and the blocked option", () => {
    expect(settingsErrorMessage("ArcFall does not allow --netrc-cmd in the raw arguments.", turkish)).toContain("--netrc-cmd");
    expect(settingsErrorMessage("ArcFall does not allow --exe (--exec) in the raw arguments.", turkish)).toContain(
      "--exe (--exec)"
    );
    expect(settingsErrorMessage("Write each raw argument as --name or --name=value: -xo", turkish)).toContain("-xo");
    expect(settingsErrorMessage("Write each raw argument as --name or --name=value: -xo", english)).toContain("-xo");
  });

  it("leaves an unknown text to the caller", () => {
    expect(settingsErrorMessage("Unknown profile setting: foo", turkish)).toBeNull();
  });
});
