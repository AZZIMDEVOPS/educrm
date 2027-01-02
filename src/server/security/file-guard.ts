const DANGEROUS_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".scr",
  ".ps1",
  ".vbs",
  ".vbe",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".php",
  ".phtml",
  ".phar",
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".rb",
  ".pl",
  ".jar",
  ".war",
  ".html",
  ".htm",
  ".xhtml",
  ".svg",
  ".hta",
  ".reg",
  ".lnk",
]);

const MALICIOUS_PDF_TOKENS = [
  /\/JavaScript\b/i,
  /\/JS\s*(\(|<)/i,
  /\/Launch\b/i,
  /\/RichMedia\b/i,
];

const POLYGLOT_SCRIPT_PATTERNS = [
  /<\s*script\b/i,
  /<\?php\b/i,
  /<\s*iframe\b/i,
  /<\s*svg\b[^>]*on[a-z]+\s*=/i,
];

/**
 * Validates filename hygiene, rejects double dangerous extensions, and scans binary content
 * for embedded active JavaScript/Launch PDF exploits or script polyglots.
 */
export function assertSafeUploadedFile(
  originalFilename: string,
  buffer: Buffer,
  detectedMime: string
): void {
  const rawName = (originalFilename ?? "").trim();
  if (!rawName || rawName.includes("\0") || rawName.includes("..") || /[\\/]/.test(rawName)) {
    throw new Error("Invalid file name. Rename the file and try uploading again.");
  }
  if (rawName.length > 220) {
    throw new Error("File name is too long (maximum 220 characters).");
  }

  // Check every dot segment to block double-extension attacks such as `cv.php.pdf` or `scan.exe.jpg`
  const lowerParts = rawName.toLowerCase().split(".");
  for (let i = 1; i < lowerParts.length; i++) {
    const ext = `.${lowerParts[i]}`;
    if (DANGEROUS_EXTENSIONS.has(ext)) {
      throw new Error(
        `Files containing the "${ext}" extension are blocked for security reasons.`
      );
    }
  }

  // Inspect leading header / text segments for script polyglots or active PDF exploits
  const sampleSize = Math.min(buffer.length, 512 * 1024);
  const latinSample = buffer.subarray(0, sampleSize).toString("latin1");

  if (detectedMime === "application/pdf") {
    for (const rx of MALICIOUS_PDF_TOKENS) {
      if (rx.test(latinSample)) {
        throw new Error(
          "This PDF contains embedded scripts or launch actions and cannot be uploaded."
        );
      }
    }
  } else if (detectedMime.startsWith("image/")) {
    const headSample = buffer.subarray(0, Math.min(buffer.length, 32 * 1024)).toString("latin1");
    for (const rx of POLYGLOT_SCRIPT_PATTERNS) {
      if (rx.test(headSample)) {
        throw new Error(
          "This image contains unexpected embedded script content and was rejected."
        );
      }
    }
  }
}
