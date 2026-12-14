// Meme lokura — punto de entrada de la app de Windows (Tauri 2).
// El juego vive en el núcleo web compartido (../dist tras build:web);
// aquí solo se crea la ventana y se registran los plugins de
// deep link (retorno del login con Google: memelokura://auth-callback)
// y opener (abrir el navegador del sistema para iniciar sesión).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error al arrancar Meme lokura");
}
