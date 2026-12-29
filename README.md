# Movistar España EPG

Fuente: programación de Movistar Plus España. El catálogo y la programación se consultan mediante los endpoints de EPG utilizados por el adaptador público de iptv-org para `movistarplus.es`.

## Archivos publicados

- `epg.xml`
- `epg.xml.gz`
- `validation.json`

## Funcionamiento

- Extracción de catálogo y programación para los próximos 3 días.
- Identificadores normalizados con prefijo `movistar.es.`.
- Horarios XMLTV expresados en UTC (`+0000`).
- Inclusión de logotipos y sinopsis cuando la fuente los proporciona.
- Eliminación de duplicados exactos.
- Si falla la extracción, se conserva la última guía válida; si no existe, se cancela la publicación.
- Actualización automática cada 3 horas y ejecución manual desde GitHub Actions.

Este repositorio es independiente de los demás proyectos de ottlat.
