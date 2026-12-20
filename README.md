# Herencia · Vídeo

PWA local de películas y series para el iPhone de Gothan, hermana de Herencia · Música.

Interfaz «Sala oscura» desde diciembre de 2026: carbón cálido, fotogramas anchos 16:9 con el título debajo, serif en títulos y dorado viejo solo para progreso, reproducir y pestaña activa. Continuar viendo reproduce al toque.

## Qué hace la V1

- Importa MP4, MOV y M4V desde Archivos y los guarda dentro de la app.
- Detecta películas y episodios por el nombre (`S01E03` o `1x03`), año y etiquetas de calidad.
- Genera un cartel desde un fotograma; también permite cambiarlo por una imagen.
- Biblioteca con Inicio, Películas, Series y Ajustes.
- Continuar viendo, progreso, vistos, favoritos, búsqueda y orden.
- Ficha editable, compartir el archivo y eliminar liberando espacio.
- Subtítulos externos SRT, VTT y ASS básico, con ajuste de sincronía.
- Reproductor con saltos de 10 segundos, doble toque lateral, velocidad, siguiente episodio, PiP y AirPlay cuando Safari los ofrece.
- Funciona sin conexión tras la primera carga.

## Límites conocidos

- Safari decide los códecs: lo seguro es H.264 o HEVC con audio AAC dentro de MP4/MOV/M4V.
- No reproduce MKV/AVI ni elige pistas incrustadas como una app nativa tipo Infuse.
- Importar copia el archivo dentro de la app. Tras importar se puede borrar el original de Archivos.
- La prueba decisiva es importar una película grande real en el iPhone XS Max y comprobar copia, búsqueda temporal y reanudación.

## Publicación

Publicada en GitHub Pages desde el repo `Gothan15/herencia-video`, igual que `herencia-musica`:
https://gothan15.github.io/herencia-video/
