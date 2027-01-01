//! Una petición con `java.net.HttpURLConnection`, desde Rust.

use super::{Envio, Pedido, Respuesta, Saco, AGENTE, A_MEDIAS};
use jni::objects::{JObject, JString, JValue};
use jni::{JNIEnv, JavaVM};
use std::sync::OnceLock;

static JAVA: OnceLock<JavaVM> = OnceLock::new();

/// En cuanto Java llama a Rust por primera vez: con eso, después puede ser al revés.
pub fn preparar(env: &JNIEnv) {
    if JAVA.get().is_none() {
        let _ = env.get_java_vm().map(|java| JAVA.set(java));
    }
}

/// Una sola, sin seguir redirecciones: el estado y las cabeceras que se piden.
pub(super) fn una(pedido: &Pedido, url: &str, _: &str, envio: Option<Envio>, pide: &[&str], saco: &mut Saco) -> Result<Respuesta, String> {
    let mut env = JAVA.get().and_then(|java| java.attach_current_thread().ok()).ok_or("Sin conexión.")?;
    let hecho = env.with_local_frame(48, |env| hablar(env, pedido, url, envio, pide, saco));
    hecho.unwrap_or_else(|e| {
        // Lo que dijo Java («Unable to resolve host…»), y no solo que hubo una excepción.
        let queja = env.exception_occurred().ok().filter(|queja| !queja.is_null());
        let _ = env.exception_clear();
        let dicho = queja.and_then(|queja| env.call_method(queja, "getMessage", "()Ljava/lang/String;", &[]).ok()?.l().ok()).map(|dicho| texto(&mut env, dicho));
        Err(format!("Sin conexión: {}", dicho.filter(|d| !d.is_empty()).unwrap_or_else(|| e.to_string())))
    })
}

fn texto(env: &mut JNIEnv, objeto: JObject) -> String {
    if objeto.is_null() { String::new() } else { env.get_string(&JString::from(objeto)).map(String::from).unwrap_or_default() }
}

fn hablar(env: &mut JNIEnv, pedido: &Pedido, url: &str, envio: Option<Envio>, pide: &[&str], saco: &mut Saco) -> jni::errors::Result<Result<Respuesta, String>> {
    const TEXTOS: &str = "(Ljava/lang/String;Ljava/lang/String;)V";
    let url = env.new_string(url)?;
    let url = env.new_object("java/net/URL", "(Ljava/lang/String;)V", &[(&url).into()])?;
    let conexion = env.call_method(url, "openConnection", "()Ljava/net/URLConnection;", &[])?.l()?;
    env.call_method(&conexion, "setInstanceFollowRedirects", "(Z)V", &[JValue::Bool(0)])?;
    env.call_method(&conexion, "setConnectTimeout", "(I)V", &[JValue::Int(10_000)])?;
    env.call_method(&conexion, "setReadTimeout", "(I)V", &[JValue::Int(pedido.plazo.as_millis().min(60_000) as i32)])?;
    for (nombre, valor) in pedido.cabeceras.iter().chain(&[("User-Agent", AGENTE)]) {
        let (nombre, valor) = (env.new_string(nombre)?, env.new_string(valor)?);
        env.call_method(&conexion, "setRequestProperty", TEXTOS, &[(&nombre).into(), (&valor).into()])?;
    }
    if let Some(cuerpo) = pedido.cuerpo {
        env.call_method(&conexion, "setDoOutput", "(Z)V", &[JValue::Bool(1)])?;
        let cuerpo = env.byte_array_from_slice(cuerpo.as_bytes())?;
        let salida = env.call_method(&conexion, "getOutputStream", "()Ljava/io/OutputStream;", &[])?.l()?;
        env.call_method(salida, "write", "([B)V", &[(&cuerpo).into()])?;
    }
    if let Some(envio) = envio {
        let verbo = env.new_string(envio.verbo)?;
        env.call_method(&conexion, "setRequestMethod", "(Ljava/lang/String;)V", &[(&verbo).into()])?;
        if envio.mide > 0 || matches!(envio.verbo, "POST" | "PUT") {
            env.call_method(&conexion, "setDoOutput", "(Z)V", &[JValue::Bool(1)])?;
            // Con cuánto mide, Java lo va mandando: sin esto lo guarda entero en la memoria.
            env.call_method(&conexion, "setFixedLengthStreamingMode", "(J)V", &[JValue::Long(envio.mide as i64)])?;
            let salida = env.call_method(&conexion, "getOutputStream", "()Ljava/io/OutputStream;", &[])?.l()?;
            let (trozo, mut aqui, mut quedan) = (env.new_byte_array(1 << 16)?, vec![0u8; 1 << 16], envio.mide);
            while quedan > 0 {
                let cabe = quedan.min(1 << 16) as usize;
                let n = match envio.cuerpo.read(&mut aqui[..cabe]) {
                    Ok(0) => Err(A_MEDIAS.to_string()),
                    otro => otro.map_err(|e| e.to_string()),
                };
                let n = match n {
                    Ok(n) => n,
                    Err(no) => {
                        env.call_method(&conexion, "disconnect", "()V", &[])?;
                        return Ok(Err(no));
                    }
                };
                // SAFETY: los mismos bytes, que Java llama con signo.
                env.set_byte_array_region(&trozo, 0, unsafe { std::slice::from_raw_parts(aqui.as_ptr().cast::<i8>(), n) })?;
                env.call_method(&salida, "write", "([BII)V", &[(&trozo).into(), JValue::Int(0), JValue::Int(n as i32)])?;
                quedan -= n as u64;
            }
            env.call_method(&salida, "close", "()V", &[])?;
        }
    }
    let estado = env.call_method(&conexion, "getResponseCode", "()I", &[])?.i()? as u16;
    let mut pedidas = Vec::new();
    for nombre in pide {
        let nombre = env.new_string(nombre)?;
        let valor = env.call_method(&conexion, "getHeaderField", "(Ljava/lang/String;)Ljava/lang/String;", &[(&nombre).into()])?.l()?;
        pedidas.push(texto(env, valor));
    }
    if (300..400).contains(&estado) {
        return Ok(Ok((estado, pedidas)));
    }
    let total = u64::try_from(env.call_method(&conexion, "getContentLengthLong", "()J", &[])?.j()?).ok();
    let entrada = env.call_method(&conexion, if estado < 400 { "getInputStream" } else { "getErrorStream" }, "()Ljava/io/InputStream;", &[])?.l()?;
    let trozo = env.new_byte_array(1 << 16)?;
    let mut aqui = vec![0; 1 << 16];
    while !entrada.is_null() {
        let Ok(leidos) = usize::try_from(env.call_method(&entrada, "read", "([B)I", &[(&trozo).into()])?.i()?) else { break };
        env.get_byte_array_region(&trozo, 0, &mut aqui[..leidos])?;
        let bytes: Vec<u8> = aqui[..leidos].iter().map(|b| *b as u8).collect();
        if let Err(no) = saco(estado, &bytes, total) {
            env.call_method(&conexion, "disconnect", "()V", &[])?;
            return Ok(Err(no));
        }
    }
    if !entrada.is_null() {
        env.call_method(&entrada, "close", "()V", &[])?;
    }
    Ok(Ok((estado, pedidas)))
}
