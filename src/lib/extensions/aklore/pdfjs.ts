// Lo único de pdf.js que Frame usa. Importarlo entero (`import('pdfjs-dist')`) traía también su editor de anotaciones, sus formularios y su capa de texto.
export { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from 'pdfjs-dist';
