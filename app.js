"use strict";

/* Herencia · Vídeo: biblioteca local de MP4/MOV para iPhone.
   Los vídeos viven en OPFS cuando Safari lo permite; si no, en IndexedDB.
   Nada sale del teléfono: no hay servidor ni cuentas. */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const estado = {
  videos: [],
  carteles: new Map(),
  urlsCarteles: new Map(),
  vista: "inicio",
  busqueda: "",
  orden: "recientes",
  detalleId: null,
  serieAbierta: null,
  preparado: null, // { id, archivo, url } listo para reproducir dentro del gesto
  actualId: null,
  subtitulos: null,
  subsActivos: true,
  temporizadorControles: null,
  ultimoGuardado: 0,
  ultimoToque: 0,
};

const ETIQUETAS_RUIDO = new Set([
  "2160p", "1080p", "720p", "480p", "4k", "uhd", "hdr", "hdr10", "dolby", "vision",
  "web", "webrip", "webdl", "bluray", "blu", "ray", "bdrip", "brrip", "dvdrip",
  "hdtv", "x264", "x265", "h264", "h265", "hevc", "avc", "aac", "ac3", "dts",
  "truehd", "atmos", "10bit", "8bit", "remux", "proper", "repack", "extended",
  "unrated", "internal", "limited", "multi", "dual", "latino", "castellano",
  "spanish", "english", "subs", "subtitulado", "amzn", "nf", "dsnp", "hmax",
]);

function escapar(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function nuevoId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `v-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatearDuracion(segundos) {
  if (!Number.isFinite(segundos) || segundos <= 0) return "—";
  const total = Math.round(segundos);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} h ${String(m).padStart(2, "0")} min`;
  return `${m} min`;
}

function formatearReloj(segundos) {
  if (!Number.isFinite(segundos) || segundos < 0) segundos = 0;
  const total = Math.floor(segundos);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function formatearTamano(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const unidades = ["B", "KB", "MB", "GB", "TB"];
  let valor = bytes;
  let i = 0;
  while (valor >= 1024 && i < unidades.length - 1) { valor /= 1024; i++; }
  return `${valor.toFixed(valor >= 100 || i === 0 ? 0 : 1).replace(".", ",")} ${unidades[i]}`;
}

function normalizar(texto) {
  return String(texto || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function limpiarTitulo(texto) {
  return String(texto || "")
    .replace(/[._]+/g, " ")
    .replace(/[\[\](){}]/g, " ")
    .split(/\s+/)
    .filter((palabra) => palabra && !ETIQUETAS_RUIDO.has(palabra.toLowerCase()))
    .join(" ")
    .replace(/\s+-\s*$/, "")
    .trim();
}

function capitalizar(texto) {
  if (!texto) return texto;
  // Solo se toca si viene todo en minúsculas o todo en mayúsculas.
  if (texto !== texto.toLowerCase() && texto !== texto.toUpperCase()) return texto;
  return texto.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

/* Lee título, año y temporada/episodio desde el nombre del archivo. */
function analizarNombre(nombreArchivo) {
  const sinExtension = nombreArchivo.replace(/\.[^.]+$/, "");
  const episodio = sinExtension.match(/(?:^|[ ._-])S(\d{1,2})E(\d{1,3})(?:$|[ ._-])/i)
    || sinExtension.match(/(?:^|[ ._-])(\d{1,2})x(\d{2,3})(?:$|[ ._-])/i);
  const anoMatch = sinExtension.match(/\b(19\d{2}|20\d{2})\b/);
  const ano = anoMatch ? Number(anoMatch[1]) : null;

  let corte = sinExtension.length;
  if (episodio) corte = Math.min(corte, episodio.index + (episodio[0].startsWith("S") || /^\d/.test(episodio[0]) ? 0 : 1));
  if (anoMatch && !episodio) corte = Math.min(corte, anoMatch.index);

  let titulo = capitalizar(limpiarTitulo(sinExtension.slice(0, corte))) || "Sin título";
  let tituloEpisodio = "";
  if (episodio) {
    const resto = sinExtension.slice(episodio.index + episodio[0].length);
    tituloEpisodio = capitalizar(limpiarTitulo(resto.replace(/\b(19\d{2}|20\d{2})\b/g, " ")));
    if (tituloEpisodio.length > 70) tituloEpisodio = "";
  }

  return {
    titulo,
    ano,
    tipo: episodio ? "serie" : "pelicula",
    temporada: episodio ? Number(episodio[1]) : null,
    episodio: episodio ? Number(episodio[2]) : null,
    tituloEpisodio,
  };
}

/* ─── IndexedDB: metadatos, carteles, subtítulos y respaldo de archivos ─── */
let promesaBD = null;
function abrirBD() {
  if (promesaBD) return promesaBD;
  promesaBD = new Promise((resolve, reject) => {
    const peticion = indexedDB.open("herencia-video", 1);
    peticion.onupgradeneeded = () => {
      const bd = peticion.result;
      if (!bd.objectStoreNames.contains("videos")) bd.createObjectStore("videos", { keyPath: "id" });
      if (!bd.objectStoreNames.contains("carteles")) bd.createObjectStore("carteles", { keyPath: "id" });
      if (!bd.objectStoreNames.contains("archivos")) bd.createObjectStore("archivos", { keyPath: "id" });
      if (!bd.objectStoreNames.contains("subtitulos")) bd.createObjectStore("subtitulos", { keyPath: "id" });
    };
    peticion.onsuccess = () => resolve(peticion.result);
    peticion.onerror = () => reject(peticion.error);
  });
  return promesaBD;
}

async function bdOperacion(almacen, modo, accion) {
  const bd = await abrirBD();
  return new Promise((resolve, reject) => {
    const tx = bd.transaction(almacen, modo);
    const peticion = accion(tx.objectStore(almacen));
    tx.oncomplete = () => resolve(peticion?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transacción cancelada"));
  });
}
const bdTodos = (almacen) => bdOperacion(almacen, "readonly", (s) => s.getAll());
const bdObtener = (almacen, id) => bdOperacion(almacen, "readonly", (s) => s.get(id));
const bdGuardar = (almacen, valor) => bdOperacion(almacen, "readwrite", (s) => s.put(valor));
const bdBorrar = (almacen, id) => bdOperacion(almacen, "readwrite", (s) => s.delete(id));

/* ─── Almacenamiento del archivo de vídeo ─── */
async function guardarArchivo(id, archivo) {
  // OPFS es mejor para películas: archivo real, sin inflar IndexedDB.
  try {
    if (!navigator.storage?.getDirectory) throw new Error("Sin OPFS");
    const raiz = await navigator.storage.getDirectory();
    const nombre = `${id}.video`;
    const handle = await raiz.getFileHandle(nombre, { create: true });
    if (!handle.createWritable) throw new Error("Sin escritura OPFS");
    const escritura = await handle.createWritable();
    await escritura.write(archivo);
    await escritura.close();
    return { almacenamiento: "opfs", nombreOPFS: nombre };
  } catch {
    await bdGuardar("archivos", { id, blob: archivo });
    return { almacenamiento: "indexeddb", nombreOPFS: null };
  }
}

async function obtenerArchivo(video) {
  if (video.almacenamiento === "opfs" && video.nombreOPFS) {
    const raiz = await navigator.storage.getDirectory();
    const handle = await raiz.getFileHandle(video.nombreOPFS);
    return handle.getFile();
  }
  const registro = await bdObtener("archivos", video.id);
  if (!registro?.blob) throw new Error("No se encontró el archivo guardado");
  return registro.blob;
}

async function borrarArchivo(video) {
  if (video.almacenamiento === "opfs" && video.nombreOPFS) {
    try {
      const raiz = await navigator.storage.getDirectory();
      await raiz.removeEntry(video.nombreOPFS);
    } catch { /* ya no estaba */ }
  }
  await bdBorrar("archivos", video.id).catch(() => {});
}

/* ─── Comprobación y cartel desde un fotograma ─── */
function esperarEvento(elemento, evento, ms) {
  return new Promise((resolve, reject) => {
    const temporizador = setTimeout(() => { limpiar(); reject(new Error("Tiempo agotado")); }, ms);
    const alEvento = () => { limpiar(); resolve(); };
    const alError = () => { limpiar(); reject(new Error("Formato no reproducible")); };
    const limpiar = () => {
      clearTimeout(temporizador);
      elemento.removeEventListener(evento, alEvento);
      elemento.removeEventListener("error", alError);
    };
    elemento.addEventListener(evento, alEvento);
    elemento.addEventListener("error", alError);
  });
}

async function inspeccionarVideo(archivo) {
  const url = URL.createObjectURL(archivo);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.src = url;
  try {
    await esperarEvento(video, "loadedmetadata", 20000);
    const duracion = Number.isFinite(video.duration) ? video.duration : 0;
    const ancho = video.videoWidth || 0;
    const alto = video.videoHeight || 0;
    let cartel = null;
    try {
      const destino = duracion > 2 ? Math.min(Math.max(duracion * 0.08, 1), duracion - 0.2) : 0;
      if (destino > 0) {
        video.currentTime = destino;
        await esperarEvento(video, "seeked", 12000);
      }
      if (ancho && alto) {
        const escala = Math.min(1, 640 / ancho);
        const lienzo = document.createElement("canvas");
        lienzo.width = Math.max(2, Math.round(ancho * escala));
        lienzo.height = Math.max(2, Math.round(alto * escala));
        lienzo.getContext("2d").drawImage(video, 0, 0, lienzo.width, lienzo.height);
        cartel = await new Promise((resolve) => lienzo.toBlob(resolve, "image/jpeg", 0.82));
      }
    } catch { /* el cartel es opcional */ }
    return { duracion, ancho, alto, cartel, reproducible: true };
  } catch {
    return { duracion: 0, ancho: 0, alto: 0, cartel: null, reproducible: false };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/* ─── Subtítulos SRT, VTT y ASS básico ─── */
function tiempoSubtitulo(texto) {
  const partes = texto.trim().replace(",", ".").split(":").map(Number);
  if (partes.some(Number.isNaN)) return 0;
  if (partes.length === 3) return partes[0] * 3600 + partes[1] * 60 + partes[2];
  if (partes.length === 2) return partes[0] * 60 + partes[1];
  return partes[0] || 0;
}

function limpiarLineaSubtitulo(texto) {
  return texto
    .replace(/\{[^}]*\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\\N/gi, "\n")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function analizarSubtitulos(texto, nombre) {
  const cues = [];
  if (/\.ass$/i.test(nombre) || texto.includes("[Events]")) {
    for (const linea of texto.split(/\r?\n/)) {
      if (!linea.startsWith("Dialogue:")) continue;
      const campos = linea.slice(9).split(",");
      if (campos.length < 10) continue;
      const inicio = tiempoSubtitulo(campos[1]);
      const fin = tiempoSubtitulo(campos[2]);
      const contenido = limpiarLineaSubtitulo(campos.slice(9).join(","));
      if (contenido && fin > inicio) cues.push({ inicio, fin, texto: contenido });
    }
    return cues;
  }
  const bloques = texto.replace(/\r/g, "").split(/\n{2,}/);
  for (const bloque of bloques) {
    const lineas = bloque.split("\n").filter((l) => l.trim());
    const indiceTiempo = lineas.findIndex((l) => l.includes("-->"));
    if (indiceTiempo < 0) continue;
    const [inicioTexto, finTexto] = lineas[indiceTiempo].split("-->");
    const inicio = tiempoSubtitulo(inicioTexto);
    const fin = tiempoSubtitulo((finTexto || "").trim().split(/\s+/)[0]);
    const contenido = limpiarLineaSubtitulo(lineas.slice(indiceTiempo + 1).join("\n"));
    if (contenido && fin > inicio) cues.push({ inicio, fin, texto: contenido });
  }
  return cues.sort((a, b) => a.inicio - b.inicio);
}

function baseParaSubtitulos(nombre) {
  return normalizar(nombre.replace(/\.[^.]+$/, "").replace(/[ ._-](es|en|spa|eng|lat|castellano|latino)$/i, ""));
}

/* ─── Biblioteca ─── */
function urlCartel(video) {
  if (estado.urlsCarteles.has(video.id)) return estado.urlsCarteles.get(video.id);
  const blob = estado.carteles.get(video.id);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  estado.urlsCarteles.set(video.id, url);
  return url;
}

function progreso(video) {
  if (!video.duracion || !video.posicion) return 0;
  return Math.min(100, Math.max(0, (video.posicion / video.duracion) * 100));
}

function metaVideo(video) {
  const partes = [];
  if (video.tipo === "serie") partes.push(`T${video.temporada || 1} E${video.episodio || 1}`);
  if (video.ano) partes.push(video.ano);
  if (video.duracion) partes.push(formatearDuracion(video.duracion));
  if (video.alto) partes.push(`${video.alto}p`);
  return partes.join(" · ");
}

function cartelHTML(video, clase = "") {
  const url = urlCartel(video);
  return `<div class="cartel-marco ${clase}">
    ${url ? `<img class="cartel" src="${url}" alt="">` : `<div class="cartel-vacio">${escapar(video.titulo)}</div>`}
    ${video.tipo === "serie" ? `<span class="insignia">T${video.temporada || 1} E${video.episodio || 1}</span>` : ""}
    ${video.visto ? `<span class="insignia visto">Visto</span>` : ""}
  </div>`;
}

function barraProgreso(video) {
  const pct = progreso(video);
  return pct > 1 && !video.visto
    ? `<div class="progreso-tarjeta"><span style="width:${pct}%"></span></div>` : "";
}

function tarjetaHTML(video) {
  return `<button class="tarjeta" type="button" data-abrir="${video.id}">
    ${cartelHTML(video)}
    <div class="tarjeta-titulo">${escapar(video.tipo === "serie" && video.tituloEpisodio ? video.tituloEpisodio : video.titulo)}</div>
    <div class="tarjeta-meta">${escapar(video.tipo === "serie" ? `${video.titulo} · ${metaVideo(video)}` : metaVideo(video))}</div>
    ${barraProgreso(video)}
  </button>`;
}

function ordenarVideos(videos) {
  const copia = [...videos];
  if (estado.orden === "titulo") copia.sort((a, b) => a.titulo.localeCompare(b.titulo, "es"));
  else if (estado.orden === "ano") copia.sort((a, b) => (b.ano || 0) - (a.ano || 0));
  else if (estado.orden === "duracion") copia.sort((a, b) => (b.duracion || 0) - (a.duracion || 0));
  else copia.sort((a, b) => (b.anadido || 0) - (a.anadido || 0));
  return copia;
}

function filtrar(videos) {
  const q = normalizar(estado.busqueda);
  if (!q) return videos;
  return videos.filter((v) => normalizar(`${v.titulo} ${v.tituloEpisodio || ""} ${v.ano || ""}`).includes(q));
}

function agruparSeries(videos) {
  const grupos = new Map();
  for (const video of videos.filter((v) => v.tipo === "serie")) {
    const clave = normalizar(video.titulo);
    if (!grupos.has(clave)) grupos.set(clave, { clave, titulo: video.titulo, episodios: [] });
    grupos.get(clave).episodios.push(video);
  }
  for (const grupo of grupos.values()) {
    grupo.episodios.sort((a, b) => (a.temporada - b.temporada) || (a.episodio - b.episodio));
    grupo.representante = grupo.episodios.find((v) => !v.visto) || grupo.episodios[0];
    grupo.temporadas = new Set(grupo.episodios.map((v) => v.temporada || 1)).size;
  }
  return [...grupos.values()].sort((a, b) => a.titulo.localeCompare(b.titulo, "es"));
}

function seccionHTML(lado, titulo, interior) {
  return `<section class="seccion">
    <div class="seccion-cabecera"><h2>${escapar(titulo)}</h2>${lado ? `<span class="versalitas">${escapar(lado)}</span>` : ""}</div>
    ${interior}
  </section>`;
}

function renderizar() {
  $$(".navegacion button").forEach((b) => b.classList.toggle("activa", b.dataset.vista === estado.vista));
  const total = estado.videos.length;
  const peliculas = estado.videos.filter((v) => v.tipo !== "serie").length;
  const episodios = total - peliculas;
  $("#resumen").textContent = total
    ? `${total} título${total === 1 ? "" : "s"}`
    : "Sin vídeos todavía";
  $("#titulo-vista").textContent = {
    inicio: estado.videos.some((v) => v.posicion > 10 && !v.visto) ? "Seguir viendo" : "Tu colección",
    peliculas: "Películas",
    series: "Series",
    ajustes: "Ajustes",
  }[estado.vista];
  $("#vacio").hidden = total > 0 || estado.vista === "ajustes";

  const contenido = $("#contenido");
  if (estado.vista === "ajustes") {
    contenido.innerHTML = ajustesHTML();
    enlazarAjustes();
    actualizarAlmacenamiento();
    return;
  }
  if (!total) { contenido.innerHTML = ""; actualizarAlmacenamiento(); return; }

  const visibles = ordenarVideos(filtrar(estado.videos));
  if (!visibles.length) {
    contenido.innerHTML = `<p class="sin-resultados">Nada coincide con «${escapar(estado.busqueda)}».</p>`;
    return;
  }

  if (estado.vista === "peliculas") {
    const lista = visibles.filter((v) => v.tipo !== "serie");
    contenido.innerHTML = lista.length
      ? `<div class="rejilla">${lista.map(tarjetaHTML).join("")}</div>`
      : `<p class="sin-resultados">Todavía no hay películas en la biblioteca.</p>`;
  } else if (estado.vista === "series") {
    const grupos = agruparSeries(visibles);
    contenido.innerHTML = grupos.length
      ? `<div class="rejilla">${grupos.map((g) => `
          <button class="tarjeta" type="button" data-serie="${escapar(g.clave)}">
            ${cartelHTML(g.representante)}
            <div class="tarjeta-titulo">${escapar(g.titulo)}</div>
            <div class="tarjeta-meta">${g.temporadas} temporada${g.temporadas === 1 ? "" : "s"} · ${g.episodios.length} episodios</div>
          </button>`).join("")}</div>`
      : `<p class="sin-resultados">Todavía no hay series en la biblioteca.</p>`;
  } else {
    const continuar = visibles
      .filter((v) => v.posicion > 10 && !v.visto)
      .sort((a, b) => (b.ultimaVez || 0) - (a.ultimaVez || 0))
      .slice(0, 10);
    const favoritos = visibles.filter((v) => v.favorito).slice(0, 12);
    let html = "";
    if (continuar.length) {
      const heroe = continuar[0];
      const quedan = (v) => `Quedan ${formatearDuracion(Math.max(0, v.duracion - v.posicion))}`;
      html += `<button class="heroe" type="button" data-reproducir="${heroe.id}" aria-label="Seguir viendo ${escapar(heroe.titulo)}">
          <div class="cartel-marco">
            ${urlCartel(heroe) ? `<img class="cartel" src="${urlCartel(heroe)}" alt="">` : `<div class="cartel-vacio">${escapar(heroe.titulo)}</div>`}
            <span class="play-flotante">▶</span>
          </div>
        </button>
        <button class="fila-texto" type="button" data-abrir="${heroe.id}">
          <div class="heroe-titulo">${escapar(heroe.tipo === "serie" && heroe.tituloEpisodio ? heroe.tituloEpisodio : heroe.titulo)}</div>
        </button>
        ${barraProgreso(heroe)}
        <p class="heroe-meta">${escapar(heroe.tipo === "serie" ? `${heroe.titulo} · T${heroe.temporada} E${heroe.episodio} · ` : "")}${quedan(heroe)}${heroe.ano ? ` · ${heroe.ano}` : ""}</p>`;
      if (continuar.length > 1) {
        html += `<div class="filas-continuar">${continuar.slice(1).map((v) => `
          <div class="fila-continuar">
            <button class="heroe" type="button" data-reproducir="${v.id}" aria-label="Seguir viendo ${escapar(v.titulo)}">
              <div class="cartel-marco">
                ${urlCartel(v) ? `<img class="cartel" src="${urlCartel(v)}" alt="">` : `<div class="cartel-vacio">${escapar(v.titulo)}</div>`}
                <span class="play-flotante">▶</span>
              </div>
            </button>
            <button class="fila-texto" type="button" data-abrir="${v.id}">
              <div class="fila-titulo">${escapar(v.tipo === "serie" && v.tituloEpisodio ? v.tituloEpisodio : v.titulo)}</div>
              <div class="tarjeta-meta">${escapar(v.tipo === "serie" ? `${v.titulo} · T${v.temporada} E${v.episodio} · ` : "")}${quedan(v)}</div>
              ${barraProgreso(v)}
            </button>
          </div>`).join("")}</div>`;
      }
    }
    if (favoritos.length) {
      html += seccionHTML(`${favoritos.length} guardado${favoritos.length === 1 ? "" : "s"}`, "Favoritos",
        `<div class="rejilla">${favoritos.map(tarjetaHTML).join("")}</div>`);
    }
    html += seccionHTML("", "Recién añadido",
      `<div class="rejilla">${visibles.slice(0, 24).map(tarjetaHTML).join("")}</div>`);
    html += `<p class="fin-coleccion">Tu colección, en este iPhone. Nada más.</p>`;
    contenido.innerHTML = html;
  }

  $$("[data-abrir]").forEach((b) => b.addEventListener("click", () => abrirDetalle(b.dataset.abrir)));
  $$("[data-serie]").forEach((b) => b.addEventListener("click", () => abrirSerie(b.dataset.serie)));
  // Continuar viendo reproduce al toque; el archivo se prepara al apoyar el dedo
  // para que el play salga dentro del gesto en iOS.
  $$("[data-reproducir]").forEach((b) => {
    const video = estado.videos.find((v) => v.id === b.dataset.reproducir);
    if (!video) return;
    b.addEventListener("pointerdown", () => prepararReproduccion(video).catch(() => {}), { once: true });
    b.addEventListener("click", () => reproducir(video, video.posicion || 0));
  });
  actualizarAlmacenamiento();
}

function ajustesHTML() {
  return `<section>
    <div class="ajustes-tarjeta">
      <h3>Almacenamiento</h3>
      <p id="ajustes-almacenamiento">Calculando…</p>
      <p>Al importar, el vídeo se copia dentro de Herencia · Vídeo. Cuando termine, puedes borrar el original de Archivos para no tenerlo dos veces.</p>
      <button id="btn-persistente" class="pill" type="button">Proteger biblioteca</button>
    </div>
    <div class="ajustes-tarjeta">
      <h3>Formatos</h3>
      <p>Esta versión está hecha para MP4, MOV y M4V que Safari ya sabe reproducir, idealmente H.264 o HEVC con audio AAC. Los subtítulos externos pueden ser SRT, VTT o ASS.</p>
    </div>
    <div class="ajustes-tarjeta">
      <h3>Instalación</h3>
      <p>En Safari: Compartir → Añadir a pantalla de inicio. Instálala antes de importar una biblioteca grande para que iOS conserve mejor sus datos.</p>
    </div>
  </section>`;
}

function enlazarAjustes() {
  $("#btn-persistente")?.addEventListener("click", async () => {
    try {
      const concedido = await navigator.storage?.persist?.();
      mostrarToast(concedido ? "Biblioteca protegida contra limpieza automática" : "iOS no concedió protección extra");
    } catch {
      mostrarToast("No se pudo pedir protección extra");
    }
    actualizarAlmacenamiento();
  });
}

async function actualizarAlmacenamiento() {
  const totalBiblioteca = estado.videos.reduce((suma, v) => suma + (v.tamano || 0), 0);
  let texto = `Biblioteca ${formatearTamano(totalBiblioteca)}`;
  try {
    const estimacion = await navigator.storage?.estimate?.();
    if (estimacion?.quota) texto += ` · Espacio web ${formatearTamano(estimacion.usage || 0)} de ${formatearTamano(estimacion.quota)}`;
    const persistente = await navigator.storage?.persisted?.();
    if (persistente) texto += " · Protegida";
  } catch { /* estimación opcional */ }
  $("#almacenamiento").textContent = texto;
  const detalle = $("#ajustes-almacenamiento");
  if (detalle) detalle.textContent = texto;
}

/* ─── Fichas ─── */
function cerrarDetalle() {
  $("#detalle").hidden = true;
  estado.detalleId = null;
  estado.serieAbierta = null;
  document.body.style.overflow = "";
}

function abrirSerie(clave) {
  const grupo = agruparSeries(estado.videos).find((g) => g.clave === clave);
  if (!grupo) return;
  estado.serieAbierta = clave;
  estado.detalleId = null;
  const representante = grupo.representante;
  const temporadas = [...new Set(grupo.episodios.map((v) => v.temporada || 1))].sort((a, b) => a - b);
  $("#detalle").innerHTML = `<div class="detalle-interior">
    <button class="detalle-volver" type="button" data-cerrar>‹ Volver</button>
    <p class="versalitas dorado detalle-programa">Serie</p>
    ${cartelHTML(representante)}
    <h2>${escapar(grupo.titulo)}</h2>
    <p class="detalle-meta">${grupo.temporadas} temporada${grupo.temporadas === 1 ? "" : "s"} · ${grupo.episodios.length} episodios · ${grupo.episodios.filter((v) => v.visto).length} vistos</p>
    ${temporadas.map((temporada) => `
      <div class="detalle-bloque"><h3>Temporada ${temporada}</h3>
      ${grupo.episodios.filter((v) => (v.temporada || 1) === temporada).map((v) => `
        <button class="episodio" type="button" data-abrir="${v.id}">
          ${cartelHTML(v)}
          <span class="episodio-textos">
            <strong><span class="episodio-numero">E${v.episodio}</span> · ${escapar(v.tituloEpisodio || `Episodio ${v.episodio}`)}</strong>
            <small>${escapar(metaVideo(v))}${v.posicion > 10 && !v.visto ? ` · Quedan ${formatearDuracion(v.duracion - v.posicion)}` : ""}</small>
          </span>
          <span class="episodio-estado${v.visto ? " visto" : ""}">${v.visto ? "visto" : "›"}</span>
        </button>`).join("")}
      </div>`).join("")}
  </div>`;
  $("#detalle").hidden = false;
  document.body.style.overflow = "hidden";
  $("[data-cerrar]").addEventListener("click", cerrarDetalle);
  $$("#detalle [data-abrir]").forEach((b) => b.addEventListener("click", () => abrirDetalle(b.dataset.abrir)));
}

async function prepararReproduccion(video) {
  if (estado.preparado?.id === video.id) return estado.preparado;
  if (estado.preparado?.url) URL.revokeObjectURL(estado.preparado.url);
  estado.preparado = null;
  const archivo = await obtenerArchivo(video);
  const url = URL.createObjectURL(archivo);
  estado.preparado = { id: video.id, archivo, url };
  return estado.preparado;
}

async function abrirDetalle(id) {
  const video = estado.videos.find((v) => v.id === id);
  if (!video) return;
  estado.detalleId = id;
  estado.serieAbierta = null;
  const subs = await bdObtener("subtitulos", id).catch(() => null);
  const puedeContinuar = video.posicion > 10 && !video.visto;
  $("#detalle").innerHTML = `<div class="detalle-interior">
    <button class="detalle-volver" type="button" data-cerrar>‹ Volver</button>
    <p class="versalitas dorado detalle-programa">${video.tipo === "serie" ? `Serie · T${video.temporada} E${video.episodio}` : "Programa de sala"}</p>
    ${cartelHTML(video)}
    <h2>${escapar(video.tipo === "serie" && video.tituloEpisodio ? video.tituloEpisodio : video.titulo)}</h2>
    <p class="detalle-meta">${escapar(video.tipo === "serie" ? `${video.titulo} · ` : "")}${escapar(metaVideo(video))}${subs ? ` · subs ${escapar(subs.nombre)}` : ""}<br>
    ${puedeContinuar ? `Vas por ${formatearReloj(video.posicion)} · quedan ${formatearDuracion(video.duracion - video.posicion)}` : video.visto ? "Marcado como visto" : "Sin empezar"}</p>
    ${barraProgreso(video)}

    <div class="detalle-acciones">
      <button id="detalle-play" class="pill pill-solida grande" type="button" disabled>Preparando…</button>
      ${puedeContinuar ? `<button id="detalle-inicio" class="pill" type="button">Desde el inicio</button>` : ""}
      <button id="detalle-favorito" class="pill" type="button">${video.favorito ? "★ Favorita" : "☆ Guardar"}</button>
      <button id="detalle-visto" class="pill" type="button">${video.visto ? "Marcar no visto" : "Marcar visto"}</button>
    </div>

    <div class="detalle-bloque">
      <h3>Archivo</h3>
      <div class="datos">
        <div class="dato"><span class="versalitas">Nombre</span><strong>${escapar(video.nombreOriginal)}</strong></div>
        <div class="dato"><span class="versalitas">Tamaño</span><strong>${formatearTamano(video.tamano)}</strong></div>
        <div class="dato"><span class="versalitas">Resolución</span><strong>${video.ancho && video.alto ? `${video.ancho} × ${video.alto}` : "No detectada"}</strong></div>
        <div class="dato"><span class="versalitas">Subtítulos</span><strong>${subs ? escapar(subs.nombre) : "Ninguno"}</strong></div>
      </div>
      ${video.reproducible === false ? `<p class="nota">Safari no pudo comprobar este archivo al importarlo. Puede que su códec de vídeo o audio no sea compatible.</p>` : ""}
      <div class="detalle-acciones">
        <button id="detalle-subs" class="pill" type="button">${subs ? "Cambiar subtítulos" : "Añadir subtítulos"}</button>
        ${subs ? `<button id="detalle-quitar-subs" class="pill" type="button">Quitar subtítulos</button>` : ""}
        <button id="detalle-cartel" class="pill" type="button">Cambiar cartel</button>
        <button id="detalle-compartir" class="pill" type="button">Compartir archivo</button>
      </div>
    </div>

    <div class="detalle-bloque">
      <h3>Editar ficha</h3>
      <form id="form-editar" class="formulario">
        <label class="campo"><span class="versalitas">Título</span><input name="titulo" value="${escapar(video.titulo)}" required></label>
        <label class="campo"><span class="versalitas">Título del episodio</span><input name="tituloEpisodio" value="${escapar(video.tituloEpisodio || "")}"></label>
        <div class="campo-fila">
          <label class="campo"><span class="versalitas">Tipo</span>
            <select name="tipo">
              <option value="pelicula" ${video.tipo !== "serie" ? "selected" : ""}>Película</option>
              <option value="serie" ${video.tipo === "serie" ? "selected" : ""}>Serie</option>
            </select>
          </label>
          <label class="campo"><span class="versalitas">Temporada</span><input name="temporada" type="number" min="0" max="99" value="${video.temporada || 1}"></label>
          <label class="campo"><span class="versalitas">Episodio</span><input name="episodio" type="number" min="0" max="999" value="${video.episodio || 1}"></label>
        </div>
        <label class="campo"><span class="versalitas">Año</span><input name="ano" type="number" min="1888" max="2100" value="${video.ano || ""}"></label>
        <button class="pill" type="submit">Guardar ficha</button>
      </form>
    </div>

    <div class="detalle-bloque">
      <h3>Eliminar</h3>
      <p class="nota">Borra el vídeo de Herencia · Vídeo y libera su espacio. No toca el original si todavía está en Archivos.</p>
      <button id="detalle-eliminar" class="pill peligro" type="button">Eliminar de la biblioteca</button>
    </div>
  </div>`;
  $("#detalle").hidden = false;
  document.body.style.overflow = "hidden";
  $("[data-cerrar]").addEventListener("click", cerrarDetalle);

  prepararReproduccion(video).then(() => {
    const boton = $("#detalle-play");
    if (!boton || estado.detalleId !== id) return;
    boton.disabled = false;
    boton.textContent = puedeContinuar ? `▶ Seguir · quedan ${formatearDuracion(video.duracion - video.posicion)}` : "▶ Reproducir";
  }).catch(() => {
    const boton = $("#detalle-play");
    if (boton) boton.textContent = "Archivo no disponible";
  });

  $("#detalle-play").addEventListener("click", () => reproducir(video, puedeContinuar ? video.posicion : 0));
  $("#detalle-inicio")?.addEventListener("click", () => reproducir(video, 0));
  $("#detalle-favorito").addEventListener("click", async () => {
    video.favorito = !video.favorito;
    await bdGuardar("videos", video);
    renderizar(); abrirDetalle(id);
  });
  $("#detalle-visto").addEventListener("click", async () => {
    video.visto = !video.visto;
    if (video.visto) video.posicion = video.duracion || video.posicion;
    else video.posicion = 0;
    await bdGuardar("videos", video);
    renderizar(); abrirDetalle(id);
  });
  $("#detalle-subs").addEventListener("click", () => $("#selector-subtitulos").click());
  $("#detalle-quitar-subs")?.addEventListener("click", async () => {
    await bdBorrar("subtitulos", id);
    mostrarToast("Subtítulos eliminados");
    abrirDetalle(id);
  });
  $("#detalle-cartel").addEventListener("click", () => $("#selector-cartel").click());
  $("#detalle-compartir").addEventListener("click", async () => {
    try {
      const preparado = await prepararReproduccion(video);
      const archivo = preparado.archivo instanceof File
        ? preparado.archivo
        : new File([preparado.archivo], video.nombreOriginal, { type: video.tipoMime || "video/mp4" });
      if (navigator.canShare?.({ files: [archivo] })) await navigator.share({ files: [archivo], title: video.titulo });
      else mostrarToast("Este navegador no permite compartir el archivo");
    } catch (error) {
      if (error?.name !== "AbortError") mostrarToast("No se pudo compartir el archivo");
    }
  });
  $("#form-editar").addEventListener("submit", async (evento) => {
    evento.preventDefault();
    const datos = new FormData(evento.currentTarget);
    video.titulo = String(datos.get("titulo") || "").trim() || video.titulo;
    video.tituloEpisodio = String(datos.get("tituloEpisodio") || "").trim();
    video.tipo = datos.get("tipo") === "serie" ? "serie" : "pelicula";
    video.temporada = video.tipo === "serie" ? Number(datos.get("temporada")) || 1 : null;
    video.episodio = video.tipo === "serie" ? Number(datos.get("episodio")) || 1 : null;
    video.ano = Number(datos.get("ano")) || null;
    await bdGuardar("videos", video);
    mostrarToast("Ficha guardada");
    renderizar(); abrirDetalle(id);
  });
  $("#detalle-eliminar").addEventListener("click", async () => {
    if (!confirm(`¿Eliminar «${video.titulo}» de Herencia · Vídeo?`)) return;
    await borrarArchivo(video);
    await bdBorrar("videos", id);
    await bdBorrar("carteles", id).catch(() => {});
    await bdBorrar("subtitulos", id).catch(() => {});
    estado.videos = estado.videos.filter((v) => v.id !== id);
    estado.carteles.delete(id);
    if (estado.urlsCarteles.has(id)) URL.revokeObjectURL(estado.urlsCarteles.get(id));
    estado.urlsCarteles.delete(id);
    if (estado.preparado?.id === id) { URL.revokeObjectURL(estado.preparado.url); estado.preparado = null; }
    cerrarDetalle();
    renderizar();
    mostrarToast("Vídeo eliminado y espacio liberado");
  });
}

/* ─── Importación ─── */
function mostrarImportacion(titulo, detalle, fraccion) {
  $("#importando").hidden = false;
  $("#importando-titulo").textContent = titulo;
  $("#importando-detalle").textContent = detalle;
  $("#importando-barra").style.width = `${Math.round(fraccion * 100)}%`;
}
function ocultarImportacion() { $("#importando").hidden = true; }

let temporizadorToast = null;
function mostrarToast(mensaje) {
  const toast = $("#toast");
  toast.textContent = mensaje;
  toast.hidden = false;
  clearTimeout(temporizadorToast);
  temporizadorToast = setTimeout(() => { toast.hidden = true; }, 3600);
}

async function guardarSubtitulos(videoId, archivo) {
  const texto = await archivo.text();
  const cues = analizarSubtitulos(texto, archivo.name);
  if (!cues.length) throw new Error("No se encontraron líneas de subtítulos");
  await bdGuardar("subtitulos", { id: videoId, nombre: archivo.name, cues, retraso: 0 });
  return cues.length;
}

async function importarArchivos(lista) {
  const archivos = [...lista];
  const videos = archivos.filter((a) => /\.(mp4|mov|m4v)$/i.test(a.name) || /^video\/(mp4|quicktime|x-m4v)$/.test(a.type));
  const subtitulos = archivos.filter((a) => /\.(srt|vtt|ass)$/i.test(a.name));
  if (!videos.length && !subtitulos.length) {
    mostrarToast("Elige vídeos MP4/MOV o subtítulos SRT, VTT o ASS");
    return;
  }

  try { await navigator.storage?.persist?.(); } catch { /* opcional */ }
  const importados = [];
  let duplicados = 0;
  let noComprobados = 0;

  for (let i = 0; i < videos.length; i++) {
    const archivo = videos[i];
    const base = i / Math.max(1, videos.length);
    if (estado.videos.some((v) => v.nombreOriginal === archivo.name && v.tamano === archivo.size)) {
      duplicados++;
      continue;
    }
    mostrarImportacion(archivo.name, `Comprobando vídeo ${i + 1} de ${videos.length}…`, base + 0.08 / videos.length);
    const info = await inspeccionarVideo(archivo);
    if (!info.reproducible) noComprobados++;
    const id = nuevoId();
    mostrarImportacion(archivo.name, `Copiando ${formatearTamano(archivo.size)} dentro de la app…`, base + 0.35 / videos.length);
    const guardado = await guardarArchivo(id, archivo);
    const analizado = analizarNombre(archivo.name);
    const video = {
      id,
      ...analizado,
      nombreOriginal: archivo.name,
      tipoMime: archivo.type || (archivo.name.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4"),
      tamano: archivo.size,
      duracion: info.duracion,
      ancho: info.ancho,
      alto: info.alto,
      reproducible: info.reproducible,
      almacenamiento: guardado.almacenamiento,
      nombreOPFS: guardado.nombreOPFS,
      posicion: 0,
      visto: false,
      favorito: false,
      anadido: Date.now(),
      ultimaVez: 0,
    };
    await bdGuardar("videos", video);
    if (info.cartel) {
      await bdGuardar("carteles", { id, blob: info.cartel });
      estado.carteles.set(id, info.cartel);
    }
    estado.videos.push(video);
    importados.push(video);
    mostrarImportacion(archivo.name, "Guardado", (i + 1) / videos.length);
  }

  let subsGuardados = 0;
  for (const archivoSubs of subtitulos) {
    const base = baseParaSubtitulos(archivoSubs.name);
    let destino = [...importados, ...estado.videos].find((v) => baseParaSubtitulos(v.nombreOriginal) === base);
    if (!destino && importados.length === 1 && subtitulos.length === 1) destino = importados[0];
    if (!destino) continue;
    try {
      await guardarSubtitulos(destino.id, archivoSubs);
      subsGuardados++;
    } catch { /* se avisa al final si no entró ninguno */ }
  }

  ocultarImportacion();
  renderizar();
  const partes = [];
  if (importados.length) partes.push(`${importados.length} vídeo${importados.length === 1 ? "" : "s"} importado${importados.length === 1 ? "" : "s"}`);
  if (subsGuardados) partes.push(`${subsGuardados} subtítulo${subsGuardados === 1 ? "" : "s"} asociado${subsGuardados === 1 ? "" : "s"}`);
  if (duplicados) partes.push(`${duplicados} duplicado${duplicados === 1 ? "" : "s"} omitido${duplicados === 1 ? "" : "s"}`);
  if (noComprobados) partes.push(`${noComprobados} sin códec comprobado`);
  mostrarToast(partes.join(" · ") || "No se importó nada nuevo");
}

/* ─── Reproductor ─── */
const reproductor = () => $("#reproductor");
const elementoVideo = () => $("#video");

function siguienteEpisodio(video) {
  if (video.tipo !== "serie") return null;
  return estado.videos
    .filter((v) => v.tipo === "serie" && normalizar(v.titulo) === normalizar(video.titulo))
    .sort((a, b) => (a.temporada - b.temporada) || (a.episodio - b.episodio))
    .find((v) => v.temporada > video.temporada || (v.temporada === video.temporada && v.episodio > video.episodio)) || null;
}

async function cargarSubtitulosActuales(video) {
  estado.subtitulos = await bdObtener("subtitulos", video.id).catch(() => null);
  estado.subsActivos = Boolean(estado.subtitulos);
  $("#rep-subs").classList.toggle("activo", estado.subsActivos);
  $("#rep-subs-nombre").textContent = estado.subtitulos ? estado.subtitulos.nombre : "Sin subtítulos";
  actualizarRetrasoSubs();
  actualizarSubtitulo();
}

function actualizarRetrasoSubs() {
  const retraso = estado.subtitulos?.retraso || 0;
  $("#rep-subs-retraso").textContent = `${retraso > 0 ? "+" : ""}${retraso.toFixed(1).replace(".", ",")} s`;
}

function actualizarSubtitulo() {
  const caja = $("#subtitulos");
  if (!estado.subsActivos || !estado.subtitulos?.cues?.length) { caja.textContent = ""; return; }
  const tiempo = elementoVideo().currentTime - (estado.subtitulos.retraso || 0);
  const cue = estado.subtitulos.cues.find((c) => tiempo >= c.inicio && tiempo <= c.fin);
  caja.textContent = cue?.texto || "";
}

function mostrarControles() {
  reproductor().classList.remove("ocultar-controles");
  clearTimeout(estado.temporizadorControles);
  estado.temporizadorControles = setTimeout(() => {
    if (!elementoVideo().paused) reproductor().classList.add("ocultar-controles");
  }, 3200);
}

function destello(texto, lado) {
  const caja = $("#destello");
  caja.textContent = texto;
  caja.style.left = lado === "izquierda" ? "8%" : "";
  caja.style.right = lado === "derecha" ? "8%" : "";
  if (lado === "centro") { caja.style.left = "50%"; caja.style.transform = "translate(-50%,-50%)"; }
  else caja.style.transform = "translateY(-50%)";
  caja.classList.add("visible");
  setTimeout(() => caja.classList.remove("visible"), 650);
}

async function guardarProgreso(forzar = false) {
  const video = estado.videos.find((v) => v.id === estado.actualId);
  const elemento = elementoVideo();
  if (!video || !Number.isFinite(elemento.currentTime)) return;
  const ahora = Date.now();
  if (!forzar && ahora - estado.ultimoGuardado < 5000) return;
  estado.ultimoGuardado = ahora;
  video.posicion = elemento.currentTime;
  if (video.duracion && video.posicion >= video.duracion * 0.92) video.visto = true;
  video.ultimaVez = ahora;
  await bdGuardar("videos", video).catch(() => {});
}

async function reproducir(video, desde = 0) {
  // En iOS el play debe salir del toque: por eso el archivo se prepara en la ficha.
  if (!estado.preparado || estado.preparado.id !== video.id) {
    mostrarToast("Preparando el vídeo…");
    try { await prepararReproduccion(video); }
    catch { mostrarToast("No se pudo abrir el archivo guardado"); return; }
  }
  estado.actualId = video.id;
  const elemento = elementoVideo();
  reproductor().hidden = false;
  document.body.style.overflow = "hidden";
  $("#rep-titulo").textContent = video.tipo === "serie" ? `${video.titulo} · T${video.temporada} E${video.episodio}` : video.titulo;
  $("#rep-subtitulo").textContent = video.tituloEpisodio || metaVideo(video);
  $("#rep-siguiente").hidden = !siguienteEpisodio(video);
  $("#rep-airplay").hidden = typeof elemento.webkitShowPlaybackTargetPicker !== "function";
  $("#rep-pip").hidden = !(document.pictureInPictureEnabled || elemento.webkitSupportsPresentationMode?.("picture-in-picture"));

  if (elemento.dataset.videoId !== video.id) {
    elemento.dataset.videoId = video.id;
    elemento.src = estado.preparado.url;
    elemento.load();
  }
  const aplicarPosicion = () => {
    if (desde > 0 && Math.abs(elemento.currentTime - desde) > 2) {
      try { elemento.currentTime = desde; } catch { /* Safari puede tardar */ }
    }
  };
  if (elemento.readyState >= 1) aplicarPosicion();
  else elemento.addEventListener("loadedmetadata", aplicarPosicion, { once: true });

  cargarSubtitulosActuales(video);
  mostrarControles();
  try {
    await elemento.play();
  } catch {
    mostrarToast("Toca ▶ para empezar la reproducción");
    mostrarControles();
  }
  actualizarBotonPlay();
}

async function cerrarReproductor() {
  await guardarProgreso(true);
  const elemento = elementoVideo();
  elemento.pause();
  reproductor().hidden = true;
  if ($("#detalle").hidden) document.body.style.overflow = "";
  renderizar();
  if (estado.detalleId) abrirDetalle(estado.detalleId);
}

function actualizarBotonPlay() {
  $("#rep-play").textContent = elementoVideo().paused ? "▶" : "❚❚";
}

function actualizarTiempo() {
  const elemento = elementoVideo();
  const duracion = Number.isFinite(elemento.duration) ? elemento.duration : 0;
  $("#rep-actual").textContent = formatearReloj(elemento.currentTime);
  $("#rep-restante").textContent = `-${formatearReloj(Math.max(0, duracion - elemento.currentTime))}`;
  if (duracion && document.activeElement !== $("#rep-progreso")) {
    $("#rep-progreso").value = String(Math.round((elemento.currentTime / duracion) * 1000));
  }
  actualizarSubtitulo();
  guardarProgreso(false);
}

function enlazarReproductor() {
  const elemento = elementoVideo();
  $("#rep-cerrar").addEventListener("click", cerrarReproductor);
  $("#rep-play").addEventListener("click", async () => {
    if (elemento.paused) await elemento.play().catch(() => {});
    else elemento.pause();
    actualizarBotonPlay(); mostrarControles();
  });
  $("#rep-atras").addEventListener("click", () => { elemento.currentTime = Math.max(0, elemento.currentTime - 10); destello("−10 s", "izquierda"); mostrarControles(); });
  $("#rep-adelante").addEventListener("click", () => { elemento.currentTime = Math.min(elemento.duration || Infinity, elemento.currentTime + 10); destello("+10 s", "derecha"); mostrarControles(); });
  $("#rep-progreso").addEventListener("input", (evento) => {
    if (Number.isFinite(elemento.duration)) elemento.currentTime = (Number(evento.target.value) / 1000) * elemento.duration;
    mostrarControles();
  });
  const velocidades = [1, 1.25, 1.5, 2, 0.75];
  $("#rep-velocidad").addEventListener("click", () => {
    const indice = velocidades.indexOf(elemento.playbackRate);
    elemento.playbackRate = velocidades[(indice + 1) % velocidades.length];
    $("#rep-velocidad").textContent = `${String(elemento.playbackRate).replace(".", ",")}×`;
    mostrarControles();
  });
  $("#rep-subs").addEventListener("click", () => {
    const panel = $("#rep-subs-panel");
    if (!estado.subtitulos) {
      panel.hidden = !panel.hidden;
      mostrarToast("Añade subtítulos desde la ficha del vídeo");
      return;
    }
    estado.subsActivos = !estado.subsActivos;
    $("#rep-subs").classList.toggle("activo", estado.subsActivos);
    panel.hidden = !estado.subsActivos;
    actualizarSubtitulo(); mostrarControles();
  });
  const cambiarRetraso = async (delta) => {
    if (!estado.subtitulos) return;
    estado.subtitulos.retraso = Math.round(((estado.subtitulos.retraso || 0) + delta) * 10) / 10;
    actualizarRetrasoSubs(); actualizarSubtitulo();
    await bdGuardar("subtitulos", estado.subtitulos).catch(() => {});
    mostrarControles();
  };
  $("#rep-subs-menos").addEventListener("click", () => cambiarRetraso(-0.5));
  $("#rep-subs-mas").addEventListener("click", () => cambiarRetraso(0.5));
  $("#rep-pip").addEventListener("click", async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (elemento.requestPictureInPicture) await elemento.requestPictureInPicture();
      else if (elemento.webkitSetPresentationMode) elemento.webkitSetPresentationMode("picture-in-picture");
    } catch { mostrarToast("PiP no está disponible para este vídeo"); }
  });
  $("#rep-airplay").addEventListener("click", () => elemento.webkitShowPlaybackTargetPicker?.());
  $("#rep-pantalla").addEventListener("click", async () => {
    try {
      if (elemento.webkitEnterFullscreen) elemento.webkitEnterFullscreen();
      else if (reproductor().requestFullscreen) await reproductor().requestFullscreen();
    } catch { mostrarToast("Pantalla completa no disponible"); }
  });
  $("#rep-siguiente").addEventListener("click", async () => {
    const actual = estado.videos.find((v) => v.id === estado.actualId);
    const siguiente = actual && siguienteEpisodio(actual);
    if (!siguiente) return;
    await guardarProgreso(true);
    await prepararReproduccion(siguiente);
    reproducir(siguiente, siguiente.visto ? 0 : siguiente.posicion || 0);
  });

  elemento.addEventListener("timeupdate", actualizarTiempo);
  elemento.addEventListener("loadedmetadata", actualizarTiempo);
  elemento.addEventListener("play", () => { actualizarBotonPlay(); mostrarControles(); });
  elemento.addEventListener("pause", () => { actualizarBotonPlay(); guardarProgreso(true); mostrarControles(); });
  elemento.addEventListener("ended", async () => {
    const actual = estado.videos.find((v) => v.id === estado.actualId);
    if (actual) { actual.visto = true; actual.posicion = actual.duracion || elemento.duration || actual.posicion; await bdGuardar("videos", actual).catch(() => {}); }
    const siguiente = actual && siguienteEpisodio(actual);
    if (siguiente) {
      mostrarToast("Siguiente episodio");
      await prepararReproduccion(siguiente);
      reproducir(siguiente, siguiente.visto ? 0 : siguiente.posicion || 0);
    } else {
      actualizarBotonPlay(); mostrarControles(); renderizar();
    }
  });
  elemento.addEventListener("error", () => {
    if (estado.actualId) mostrarToast("Safari no pudo reproducir este archivo o su códec");
  });

  elemento.addEventListener("click", (evento) => {
    const ahora = Date.now();
    const rect = elemento.getBoundingClientRect();
    const fraccion = (evento.clientX - rect.left) / rect.width;
    if (ahora - estado.ultimoToque < 320) {
      if (fraccion < 0.38) { elemento.currentTime = Math.max(0, elemento.currentTime - 10); destello("−10 s", "izquierda"); }
      else if (fraccion > 0.62) { elemento.currentTime += 10; destello("+10 s", "derecha"); }
      estado.ultimoToque = 0;
      return;
    }
    estado.ultimoToque = ahora;
    setTimeout(() => {
      if (estado.ultimoToque !== ahora) return;
      if (reproductor().classList.contains("ocultar-controles")) mostrarControles();
      else if (!elemento.paused) reproductor().classList.add("ocultar-controles");
      else mostrarControles();
    }, 330);
  });
}

/* ─── Arranque ─── */
async function cargarBiblioteca() {
  const [videos, carteles] = await Promise.all([bdTodos("videos"), bdTodos("carteles")]);
  estado.videos = videos || [];
  estado.carteles = new Map((carteles || []).map((c) => [c.id, c.blob]));
  renderizar();
}

function enlazarInterfaz() {
  const abrirSelector = () => $("#selector-archivos").click();
  $("#btn-importar").addEventListener("click", abrirSelector);
  $("#btn-importar-vacio").addEventListener("click", abrirSelector);
  $("#selector-archivos").addEventListener("change", async (evento) => {
    const archivos = evento.target.files;
    evento.target.value = "";
    try { await importarArchivos(archivos); }
    catch (error) {
      ocultarImportacion();
      mostrarToast(error?.name === "QuotaExceededError" ? "No queda espacio suficiente en el iPhone" : "La importación se detuvo por un error");
      renderizar();
    }
  });
  $("#selector-subtitulos").addEventListener("change", async (evento) => {
    const archivo = evento.target.files[0];
    evento.target.value = "";
    if (!archivo || !estado.detalleId) return;
    try {
      const lineas = await guardarSubtitulos(estado.detalleId, archivo);
      mostrarToast(`Subtítulos guardados · ${lineas} líneas`);
      abrirDetalle(estado.detalleId);
    } catch { mostrarToast("No se pudieron leer esos subtítulos"); }
  });
  $("#selector-cartel").addEventListener("change", async (evento) => {
    const archivo = evento.target.files[0];
    evento.target.value = "";
    if (!archivo || !estado.detalleId) return;
    await bdGuardar("carteles", { id: estado.detalleId, blob: archivo });
    estado.carteles.set(estado.detalleId, archivo);
    if (estado.urlsCarteles.has(estado.detalleId)) URL.revokeObjectURL(estado.urlsCarteles.get(estado.detalleId));
    estado.urlsCarteles.delete(estado.detalleId);
    renderizar(); abrirDetalle(estado.detalleId);
    mostrarToast("Cartel actualizado");
  });
  $("#busqueda").addEventListener("input", (evento) => { estado.busqueda = evento.target.value; renderizar(); });
  $("#orden").addEventListener("change", (evento) => { estado.orden = evento.target.value; renderizar(); });
  $$(".navegacion button").forEach((boton) => boton.addEventListener("click", () => {
    estado.vista = boton.dataset.vista;
    window.scrollTo({ top: 0 });
    renderizar();
  }));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) guardarProgreso(true);
  });
  window.addEventListener("pagehide", () => { guardarProgreso(true); });
}

enlazarInterfaz();
enlazarReproductor();
cargarBiblioteca().catch(() => mostrarToast("No se pudo abrir la biblioteca local"));

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

// Asidero mínimo para pruebas automatizadas; no guarda datos fuera del teléfono.
window.HerenciaVideo = { estado, analizarNombre, analizarSubtitulos, importarArchivos };
