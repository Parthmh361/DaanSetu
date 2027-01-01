// Reads the 12-digit reference from a payment screenshot, on this computer: the picture is not stored and goes to no outside service.
import { createWorker } from 'tesseract.js';
import eng from '@tesseract.js-data/eng';

let worker = null, idle = null, line = Promise.resolve();
// One picture at a time. The reader takes about 150 MB of memory, so it is closed when nobody has used it for two minutes.
export const readScreenshot = (image) => (line = line.catch(() => {}).then(async () => {
  clearTimeout(idle);
  worker ??= await createWorker('eng', 1, { langPath: eng.langPath, gzip: eng.gzip, cacheMethod: 'none', errorHandler: () => {} }); // without the handler a broken picture stops the whole program; the error still reaches the caller
  worker.worker.ref();
  try { return (await worker.recognize(image)).data.text; } finally {
    worker.worker.unref(); // an idle reader must not keep the program from ending
    idle = setTimeout(() => { worker?.terminate(); worker = null; }, 120e3).unref();
  }
}));

const LABEL = /(?:utr|upi|rrn|ref(?:erence)?|transaction|txn)[^\n\d]{0,30}\n?[^\n\d]{0,12}((?:\d[ ]?){12})(?!\d)/i;
// Payment apps write "UPI transaction ID", "UTR" or "UPI Ref No", some with spaces inside the number.
export function paymentRef(text) {
  const named = text.match(LABEL)?.[1], all = [...new Set([...text.matchAll(/(?<!\d)(?:\d{12}|\d{4} \d{4} \d{4})(?!\d)/g)].map((m) => m[0].replace(/ /g, '')))].filter((n) => !/^91[6-9]\d{9}$/.test(n));
  return named?.replace(/ /g, '') ?? (all.length === 1 ? all[0] : null);
}
