import "@webcomponents/scoped-custom-element-registry/scoped-custom-element-registry.min";
import "../homeassistant-frontend/src/resources/scoped-registry-ready";
import "../homeassistant-frontend/src/resources/append-ha-style";
import "./statistics-doctor-panel";

const baseStyle = document.createElement("style");
baseStyle.textContent = `
  html {
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
  }
  body {
    font-family: var(--ha-font-family-body);
    -moz-osx-font-smoothing: grayscale;
    -webkit-font-smoothing: antialiased;
    font-weight: 400;
    margin: 0;
    padding: 0;
    height: 100%;
  }
`;
document.head.append(baseStyle);
