// Everything imported from the sibling packages, in one place, by the names fixed in docs/DEVELOPMENT.md.
// TODO: if a name changes in @paylock/core or @paylock/docs, fix it here only.
export {
  loadCase, runChecks, reconcileStatement, validateIfsc, validateIban, parseMoney, parseDate,
} from '@paylock/core';
export {
  parseEml, extractPdfText, extractInvoiceFromText, validateExtraction, emailRiskSignals,
} from '@paylock/docs';
