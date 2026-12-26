import { readFileSync, realpathSync } from 'node:fs';
import ts from 'typescript';
import type { Plugin } from 'vite';

// ============================================================
// Quitar de una librería lo que Frame no puede llegar a usar.
//
// El empaquetador ya quita funciones y clases sueltas, pero no los métodos de una clase
// ni lo que una librería publica entero para quien quiera. pdf.js, por ejemplo, trae un
// editor de anotaciones, formularios XFA y un unidor de documentos: la mitad de su peso.
//
// La regla es de nombres, y por eso segura: una pieza (función, clase, variable, método
// o respuesta a un mensaje) se queda si su nombre aparece en CUALQUIER sitio vivo del
// programa, sea como llamada, como clave o como texto entre comillas. Se empieza por lo
// que Frame nombra y se sigue hasta que nada nuevo aparece. Con dudas, se queda.
// Se recalcula en cada compilación: si mañana Frame usa algo más, vuelve solo. Lo que se
// quita deja sus saltos de línea: nada cambia de sitio y los mapas del código siguen valiendo.
// ============================================================

/** Lo que el lenguaje o el navegador llaman por su cuenta, sin que nadie lo nombre. */
const IMPLICIT = new Set(['constructor', 'toString', 'toJSON', 'valueOf', 'then', 'catch', 'finally', 'next', 'return', 'throw', 'handleEvent']);
/** `handler.on("GetPage", …)`: la respuesta a un mensaje que quizá nadie envía. */
const isReply = (node: ts.Node): node is ts.ExpressionStatement & { expression: ts.CallExpression } =>
  ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression) &&
  node.expression.expression.name.text === 'on' && node.expression.arguments.length === 2 && ts.isStringLiteral(node.expression.arguments[0]!);

interface Piece {
  /** El nombre que la mantiene viva; sin nombre, vive con la pieza que la contiene. */
  name: string | null;
  owner: Piece | null;
  file: number;
  /** Lo que se quita del archivo si muere. */
  cut: [number, number] | null;
  mentions: Set<string>;
  live: boolean;
}

export function podar(files: { name: string; text: string; exports: string[] }[], roots: Iterable<string>): { code: string; cut: string[] }[] {
  const pieces: Piece[] = [];
  const edits: [from: number, to: number, put: string][][] = files.map(() => []);
  for (const [file, { name, text, exports }] of files.entries()) {
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    const add = (label: string | null, owner: Piece | null, cut: [number, number] | null): Piece => {
      const piece: Piece = { name: label, owner, file, cut, mentions: new Set(), live: false };
      pieces.push(piece);
      return piece;
    };
    const read = (node: ts.Node, piece: Piece): void => {
      if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) piece.mentions.add(node.text);
      else if (ts.isStringLiteralLike(node)) piece.mentions.add(node.text);
      else if (ts.isClassLike(node)) return readClass(node, piece);
      else if (isReply(node)) {
        const [message, answer] = node.expression.arguments;
        read(node.expression.expression, piece);
        return read(answer!, add((message as ts.StringLiteral).text, piece, [node.getFullStart(), node.end]));
      }
      ts.forEachChild(node, (child) => read(child, piece));
    };
    const readClass = (node: ts.ClassLikeDeclaration, piece: Piece): void => {
      node.heritageClauses?.forEach((clause) => read(clause, piece));
      for (const member of node.members) {
        const label = member.name && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
        if (!label || IMPLICIT.has(label)) {
          read(member, piece);
          continue;
        }
        const own = add(label, piece, [member.getFullStart(), member.end]);
        ts.forEachChild(member, (child) => child !== member.name && read(child, own));
      }
    };
    for (const node of source.statements) {
      const cut: [number, number] = [node.getFullStart(), node.end];
      if (ts.isFunctionDeclaration(node) && node.name) {
        const own = add(node.name.text, null, cut);
        ts.forEachChild(node, (child) => child !== node.name && read(child, own));
      } else if (ts.isClassDeclaration(node) && node.name) readClass(node, add(node.name.text, null, cut));
      else if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 && ts.isIdentifier(node.declarationList.declarations[0]!.name)) {
        const [only] = node.declarationList.declarations;
        const own = add((only!.name as ts.Identifier).text, null, cut);
        if (only!.initializer) read(only!.initializer, own);
      } else if (ts.isExportDeclaration(node)) {
        edits[file]!.push([node.getStart(), node.end, `export { ${exports.join(', ')} };`]);
        for (const each of exports) add(null, null, null).mentions.add(each);
      } else if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) && node.expression.left.getText().startsWith('globalThis.')) {
        edits[file]!.push([...cut, '']); // lo que publica para otros programas
      } else read(node, add(null, null, null));
    }
  }

  const known = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const piece of pieces) {
      if (piece.live || (piece.owner && !piece.owner.live) || (piece.name !== null && !known.has(piece.name))) continue;
      piece.live = grew = true;
      for (const mention of piece.mentions) known.add(mention);
    }
  }
  const gone = pieces.filter((piece) => !piece.live && piece.cut && (!piece.owner || piece.owner.live));
  for (const piece of gone) edits[piece.file]!.push([...piece.cut!, '']);
  return files.map(({ text }, file) => {
    let at = 0;
    let code = '';
    for (const [from, to, put] of edits[file]!.sort((a, b) => a[0] - b[0])) {
      code += text.slice(at, from) + put + text.slice(from, to).replace(/[^\n]+/g, '');
      at = to;
    }
    return { code: code + text.slice(at), cut: gone.filter((piece) => piece.file === file).map((piece) => piece.name!) };
  });
}

export interface Part {
  file: string;
  /** Lo que se importa de ella. */
  exports: string[];
  /** Condiciones que en Frame solo tienen una respuesta: [lo que dice, lo que se deja, cuántas veces está]. */
  settled: [find: string | RegExp, put: string, times: number][];
}

/** El texto de una pieza con sus condiciones ya contestadas. Si la librería cambió y alguna no está, no se adivina. */
export function settle({ file, settled }: Part): string {
  let text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  for (const [find, put, times] of settled) {
    let found = 0;
    text = text.replaceAll(find, () => (found++, put));
    if (found !== times) throw new Error(`${file}: «${find}» está ${found} veces, y se esperaba ${times}. ¿Cambió la librería?`);
  }
  return text;
}

/** `parts`: los archivos de la librería que hablan entre sí (juntos, son el programa). `users`: los de Frame que la usan. */
export function podaLibreria(parts: Part[], users: string[]): Plugin {
  let ready: Map<string, string> | undefined;
  // El empaquetador nombra los archivos por su ruta real: `node_modules` puede ser un enlace a otra carpeta.
  const slash = (file: string) => file.replace(/\\/g, '/');
  const names = parts.map(({ file }) => slash(realpathSync.native(file)));
  const compute = () => {
    const roots = new Set<string>();
    for (const file of users) for (const [word] of readFileSync(file, 'utf8').matchAll(/[\w$]+/g)) roots.add(word);
    const outputs = podar(parts.map((part) => ({ name: part.file, text: settle(part), exports: part.exports })), roots);
    return new Map(names.map((name, i) => [name, outputs[i]!.code]));
  };
  return {
    name: 'frame-poda-librerias',
    apply: 'build',
    transform: {
      order: 'pre',
      handler(_code, id) {
        return names.includes(slash(id)) ? { code: (ready ??= compute()).get(slash(id))!, map: null } : null;
      },
    },
  };
}
