/** Acentos que el arranque acepta en data-accent; deben coincidir con HUBLY_ACCENTS de @hubly/ui sin «azul» (lo comprueba tests/theme-bootstrap.test.ts). */
export const BOOTSTRAP_ACCENTS = ["oled", "grafito", "coral", "violeta", "turquesa", "verde", "ambar", "rosa", "personalizado"] as const;

/** Estilos de navegación que el arranque aplica en data-nav-style; «riel» es el valor por defecto sin atributo. */
export const BOOTSTRAP_NAV_STYLES = ["clasica", "compacta"] as const;

/**
 * Antes de pintar: activa las animaciones de entrada (solo con JavaScript) y aplica el tema guardado; sin preferencia queda el claro (#85).
 * El acento libre se pinta aquí con el texto de mejor contraste (blanco o #0C0D0F, luminancia + 0,05 = 0,0539); al cargar, @hubly/ui lo ajusta al tema y estilo (acentoAccesible).
 * Cualquier valor guardado que no esté en las listas se descarta antes de pintar.
 */
export const THEME_BOOTSTRAP = `document.documentElement.classList.add("hubly-motion");try{var t=localStorage.getItem("hubly-theme");var s=t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.setAttribute("data-theme",t==="dark"||s?"dark":"light");var a=localStorage.getItem("hubly-accent");if(a&&/^(${BOOTSTRAP_ACCENTS.join("|")})$/.test(a))document.documentElement.setAttribute("data-accent",a);var c=localStorage.getItem("hubly-accent-color");if(a==="personalizado"&&c&&/^#[0-9a-f]{6}$/i.test(c)){var d=document.documentElement.style,l=[1,3,5].map(function(i){var v=parseInt(c.slice(i,i+2),16)/255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)}),y=0.2126*l[0]+0.7152*l[1]+0.0722*l[2];d.setProperty("--accent-custom",c);d.setProperty("--accent-custom-on",1.05/(y+0.05)>=(y+0.05)/0.0539?"var(--accent-on-claro)":"var(--accent-on-oscuro)")}var h=localStorage.getItem("hubly-hud");if(h==="grande"||h==="muy-grande")document.documentElement.setAttribute("data-hud",h);var n=localStorage.getItem("hubly-nav-style");if(n&&/^(${BOOTSTRAP_NAV_STYLES.join("|")})$/.test(n))document.documentElement.setAttribute("data-nav-style",n);var e=localStorage.getItem("hubly-estilo");if(e&&/^(papel|niebla|calido|medianoche|carbon)$/.test(e))document.documentElement.setAttribute("data-estilo",e)}catch(e){document.documentElement.setAttribute("data-theme","light")}`;
