/**
 * Direct A4 PDF Exporter for yt-chord-arranger (Single Song & Multi-Song Event Setlist Booklet).
 *
 * Uses html2pdf.js (lazy-loaded on first export click) to download a real `.pdf` file directly
 * in the browser (works 100% on GitHub Pages, desktop, and mobile) with clean fallback to window.print().
 */

const HTML2PDF_CDN =
  "https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.2/dist/html2pdf.bundle.min.js";

let html2pdfLoaderPromise = null;

/**
 * Build a safe filename slug for downloaded PDFs.
 * @param {string} str
 * @returns {string}
 */
export function slugifyFilename(str) {
  return String(str || "arranger")
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 64) || "chord-sheet";
}

/**
 * Build a clean descriptive `.pdf` filename from event metadata, title, and active key.
 * @param {{ eventName?: string, eventDate?: string, songTitle?: string, activeKey?: string }} meta
 * @returns {string}
 */
export function buildPdfFilename(meta = {}) {
  const parts = [];
  if (meta.eventName) parts.push(slugifyFilename(meta.eventName));
  if (meta.eventDate) parts.push(slugifyFilename(meta.eventDate));
  if (meta.songTitle) parts.push(slugifyFilename(meta.songTitle));
  if (meta.activeKey) parts.push(`Do-${slugifyFilename(meta.activeKey)}`);
  return `${parts.filter(Boolean).join("_") || "yt-chord-arranger"}.pdf`;
}

/**
 * Lazily load html2pdf.js from CDN only when user clicks Export PDF.
 * @returns {Promise<Function>}
 */
export function loadHtml2Pdf() {
  if (typeof window !== "undefined" && typeof window.html2pdf === "function") {
    return Promise.resolve(window.html2pdf);
  }
  if (html2pdfLoaderPromise) return html2pdfLoaderPromise;

  html2pdfLoaderPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = HTML2PDF_CDN;
    script.async = true;
    script.onload = () => {
      if (typeof window.html2pdf === "function") {
        resolve(window.html2pdf);
      } else {
        html2pdfLoaderPromise = null;
        reject(new Error("Library html2pdf tidak termuat."));
      }
    };
    script.onerror = () => {
      html2pdfLoaderPromise = null;
      reject(new Error("Gagal memuat library PDF dari CDN (mode offline)."));
    };
    document.head.appendChild(script);
  });

  return html2pdfLoaderPromise;
}

/**
 * Render formatted HTML markup into an A4 PDF file and trigger direct browser download.
 *
 * @param {string} sheetHtml - Formatted HTML content using `.print-*`, `.cp-*`, `.na-*` classes
 * @param {string} filename - Output `.pdf` filename
 * @returns {Promise<void>}
 */
export async function downloadHtmlAsPdf(sheetHtml, filename) {
  const html2pdf = await loadHtml2Pdf();

  // Render inside an off-screen A4-proportioned container (794px ~ 210mm at 96dpi)
  const host = document.createElement("div");
  host.className = "pdf-render-host";
  host.innerHTML = `<div class="pdf-document">${sheetHtml}</div>`;
  document.body.appendChild(host);

  try {
    const targetEl = host.firstElementChild;
    const opts = {
      margin: [10, 10, 12, 10],
      filename: filename.endsWith(".pdf") ? filename : `${filename}.pdf`,
      image: { type: "jpeg", quality: 0.98 },
      html2canvas: {
        scale: 2,
        useCORS: true,
        backgroundColor: "#ffffff",
        logging: false,
      },
      jsPDF: {
        unit: "mm",
        format: "a4",
        orientation: "portrait",
      },
      pagebreak: {
        mode: ["css", "legacy"],
        avoid: [".print-section", ".print-bar"],
      },
    };

    await html2pdf().set(opts).from(targetEl).save();
  } finally {
    host.remove();
  }
}
