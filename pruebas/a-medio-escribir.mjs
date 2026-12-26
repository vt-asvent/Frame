// Una página de Google con algo escrito sin enviar no se cierra sola a la media hora (src-tauri/src/lib.rs, `writing`).
//   node pruebas/a-medio-escribir.mjs
import { readFileSync } from 'node:fs';
import { mirar, terminar } from './app.mjs';
import { abrirNavegador } from './navegador.mjs';

const guion = /const LOOK: &str = r#"([\s\S]+?)"#;/.exec(readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8'))[1];
const nav = await abrirNavegador();
try {
  const p = await nav.pagina('about:blank');
  const con = async (html) => { await p.ev(`document.body.innerHTML = ${JSON.stringify(html)}; 0`); return p.ev(guion); };
  mirar('sin nada escrito, se puede cerrar', (await con('<input value="buscar"><textarea> \n </textarea><div contenteditable><br></div><div contenteditable="false">fijo</div>')) === false);
  mirar('una respuesta en un cuadro de texto', (await con('<textarea>Mi respuesta</textarea>')) === true);
  mirar('un comentario en uno con formato', (await con('<div contenteditable="true"><b>Profe</b>, una duda</div>')) === true);
  await con('<iframe srcdoc="<textarea>dentro</textarea>"></iframe>');
  await p.hasta(`!!document.querySelector('iframe').contentDocument?.querySelector('textarea')`);
  mirar('y dentro de otro marco', (await p.ev(guion)) === true);
} finally {
  await nav.cerrar();
}
terminar();
