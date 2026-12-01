'use strict';

// Both JavaScript and the native inventory host consume this single policy
// for identifying official Google Antigravity Desktop / IDE executables.
const RULES = Object.freeze({
  executableNames: Object.freeze(['Antigravity.exe', 'Antigravity IDE.exe']),
  unpackagedExecutable: String.raw`^(?:google\\)?(?:antigravity|antigravity ide|google antigravity)\\(?:app\\)?(?:antigravity|antigravity ide)\.exe$`,
  absolutePath: String.raw`^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)`,
  traversal: String.raw`(?:^|\\)\.{1,2}(?:\\|$)`,
});

function canonicalWindowsPath(value) {
  if (typeof value !== 'string' || /[\0\r\n]/.test(value)) return '';
  let file = value.replaceAll('/', '\\');
  if (file.toLowerCase().startsWith('\\\\?\\unc\\')) file = '\\\\' + file.slice(8);
  else if (/^\\\\\?\\[a-z]:\\/i.test(file)) file = file.slice(4);
  if (!new RegExp(RULES.absolutePath, 'i').test(file) || new RegExp(RULES.traversal).test(file)) return '';
  return file.toLowerCase();
}

function classifyAntigravityDesktop({ path: value, packageFamilyName = null } = {}, { localAppData = process.env.LOCALAPPDATA, programFiles = process.env.ProgramFiles } = {}) {
  if (packageFamilyName !== null && (typeof packageFamilyName !== 'string' || !packageFamilyName)) return null;
  const file = canonicalWindowsPath(value);
  if (!file) return false;
  const matcher = new RegExp(RULES.unpackagedExecutable, 'i');
  const roots = [];
  const local = canonicalWindowsPath(localAppData);
  if (local) roots.push(local.replace(/\\+$/, '') + '\\programs\\');
  const pf = canonicalWindowsPath(programFiles);
  if (pf) roots.push(pf.replace(/\\+$/, '') + '\\');
  return roots.some(prefix => file.startsWith(prefix) && matcher.test(file.slice(prefix.length)));
}

const csharpString = value => '@"' + value.replaceAll('"', '""') + '"';
const IDENTITY_CSHARP = `
public static class MaidAntigravityIdentity {
    static string Canonical(string value) {
        if (string.IsNullOrEmpty(value) || value.IndexOf('\\0') >= 0 || value.IndexOf('\\r') >= 0 || value.IndexOf('\\n') >= 0) return "";
        var file = value.Replace('/', '\\\\');
        if (file.StartsWith(@"\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase)) file = @"\\\\" + file.Substring(8);
        else if (System.Text.RegularExpressions.Regex.IsMatch(file, @"^\\\\\\\\\\?\\\\[a-z]:\\\\", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) file = file.Substring(4);
        if (!System.Text.RegularExpressions.Regex.IsMatch(file, ${csharpString(RULES.absolutePath)}, System.Text.RegularExpressions.RegexOptions.IgnoreCase)
            || System.Text.RegularExpressions.Regex.IsMatch(file, ${csharpString(RULES.traversal)})) return "";
        return file;
    }
    public static bool IsOfficialDesktop(string value, string packageFamilyName, string localAppData) {
        var file = Canonical(value);
        if (file.Length == 0) return false;
        var local = Canonical(localAppData);
        if (local.Length > 0) {
            var programs = local.TrimEnd('\\\\') + @"\\Programs\\";
            if (file.StartsWith(programs, StringComparison.OrdinalIgnoreCase)
                && System.Text.RegularExpressions.Regex.IsMatch(file.Substring(programs.Length), ${csharpString(RULES.unpackagedExecutable)}, System.Text.RegularExpressions.RegexOptions.IgnoreCase)) {
                return true;
            }
        }
        var pf = Canonical(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
        if (pf.Length > 0) {
            var pfPrefix = pf.TrimEnd('\\\\') + @"\\";
            if (file.StartsWith(pfPrefix, StringComparison.OrdinalIgnoreCase)
                && System.Text.RegularExpressions.Regex.IsMatch(file.Substring(pfPrefix.Length), ${csharpString(RULES.unpackagedExecutable)}, System.Text.RegularExpressions.RegexOptions.IgnoreCase)) {
                return true;
            }
        }
        return false;
    }
}
`;

module.exports = { RULES, canonicalWindowsPath, classifyAntigravityDesktop, IDENTITY_CSHARP };
