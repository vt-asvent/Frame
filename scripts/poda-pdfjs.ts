import path from 'node:path';
import type { Plugin } from 'vite';
import { podaLibreria } from './poda-librerias';

// ============================================================
// pdf.js, solo con lo que la Biblioteca usa: abrir un PDF y dibujar sus páginas.
//
// `settled` son preguntas que pdf.js se hace al funcionar y que en Frame tienen siempre la
// misma respuesta, porque depende de cómo la llama (src/lib/extensions/aklore/pdf.ts): sin
// formularios XFA, sin editar anotaciones, sin capa de texto, sin Node. Contestarlas aquí
// deja sin nadie que las nombre a las piezas que solo servían para la otra respuesta. Si una
// versión nueva de pdf.js cambia una de esas líneas, la compilación se detiene y lo dice.
// ============================================================

const BASE = path.resolve(__dirname, '..');
const BUILD = path.join(BASE, 'node_modules/pdfjs-dist/build');

const ASK_DICTIONARY = `const request = new XMLHttpRequest();
  request.open("GET", "/brotli.dic", false);
  request.responseType = "arraybuffer";
  request.send();
  if (request.status !== 200) throw new Error("brotli.dic");
  const dictionaryData = new Int8Array(request.response);
  const dictionarySizeBits = Int32Array.from("AAAAKKLLKKKKKJJIHHIHHGGFF", (c) => c.charCodeAt(0) - 65);`;

export const podaPdfjs = (): Plugin =>
  podaLibreria(
    [
      {
        file: path.join(BUILD, 'pdf.mjs'),
        exports: ['getDocument', 'GlobalWorkerOptions', 'PDFDataRangeTransport'],
        settled: [
          [/^const isNodeJS = .*$/gm, 'const isNodeJS = false;', 1],
          // Los datos llegan enteros o por tramos (`data`, `range`): nunca es pdf.js quien los baja.
          ['const url = src.url ? getUrlProp(src.url) : null;', 'const url = null;', 1],
          ['const NetworkStream = getNetworkStream(url);\n      networkStream = new NetworkStream({', 'networkStream = ({', 1],
          ['const enableWebGPU = src.enableWebGPU === true;', 'const enableWebGPU = false;', 1],
          // Nadie edita: en el almacén de anotaciones no entra ningún editor.
          [/[\w.]+ instanceof AnnotationEditor\b/g, 'false', 5],
          ['TextLayer.cleanup();', '', 2],
          [/globalThis\._pdfjsTestingUtils = \{[^}]*\};/g, '', 1],
          ['!!canvas && !this.recordedBBoxes && (recordOperations || recordForDebugger)', 'false', 1],
          ['!!canvas && !this.imageCoordinates && recordImages', 'false', 1],
        ],
      },
      {
        file: path.join(BUILD, 'pdf.worker.mjs'),
        exports: ['WorkerMessageHandler'],
        settled: [
          [/^const isNodeJS = .*$/gm, 'const isNodeJS = false;', 1],
          // Un filtro nuevo de los PDF, Brotli, que casi ninguno usa. Su diccionario pesa más que el resto del filtro y el programa
          // ya lo lleva: se le pide (comun/src/interfaz.rs), y solo si llega un PDF así.
          [/const dictionaryData = new Int8Array\(122784\);\n  const dictionarySizeBits = new Int32Array\(25\);\n  unpackDictionaryData\(.*, "AAAAKKLLKKKKKJJIHHIHHGGFF"\);/g, ASK_DICTIONARY, 1],
          ['let BrotliDecode = makeBrotliDecode();', 'let BrotliDecode = (bytes) => (BrotliDecode = makeBrotliDecode())(bytes);', 1],
          // enableXfa: false.
          ['data ? new XFAFactory(data) : null', 'null', 1],
          ['const isPureXfa = await pdfManager.ensureDoc("isPureXfa");', 'const isPureXfa = false;', 1],
          ['await pdfManager.ensureDoc("loadXfaResources", [handler, task]);', '', 1],
          ['getXfaFontName(fontName.name)', 'null', 1],
          ['getXfaFontDict(fontName.name)', 'dict', 1],
          // El texto con formato de un globo de anotación: solo lo enseña la capa de anotaciones, no el dibujo de la página.
          [/XFAFactory\.getRichTextAsHtml\([^;]+\);/g, 'null;', 2],
          // Anotaciones nuevas, las del editor: no hay.
          ['!this.xfaFactory ? getNewAnnotationsMap(annotationStorage) : null', 'null', 1],
        ],
      },
    ],
    ['src/lib/extensions/aklore/pdf.ts', 'src/lib/extensions/aklore/pdfjs.ts', 'src/components/library/BibFileDialog.tsx'].map((file) => path.join(BASE, file))
  );
