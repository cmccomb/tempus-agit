(function (root, factory) {
  const catalog = factory();
  if (typeof module === "object" && module.exports) module.exports = catalog;
  else root.ChronoModes = catalog;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const GEOMETRY = Object.freeze({
    INTERNAL_DOMAIN: "internal-domain",
    EXTERNAL_FIELD: "external-field",
    PROXY_OBJECT: "proxy-object"
  });

  // Rotation uses this order when mapping a time bucket to an enabled mode.
  const META = Object.freeze({
    thermal: { name: "THERMAL DIFFUSION", quantity: "TEMPERATURE", geometry: GEOMETRY.INTERNAL_DOMAIN },
    thermalfield: { name: "EXTERNAL THERMAL FIELD", quantity: "TEMPERATURE", geometry: GEOMETRY.EXTERNAL_FIELD },
    wave: { name: "INTERNAL WAVES · DISTAL LAUNCH", quantity: "DISPLACEMENT", geometry: GEOMETRY.INTERNAL_DOMAIN },
    wavescattering: { name: "EXTERNAL WAVE SCATTERING", quantity: "ACOUSTIC PRESSURE", geometry: GEOMETRY.EXTERNAL_FIELD },
    drivenwave: { name: "NUMERAL-DRIVEN WAVES", quantity: "ACOUSTIC PRESSURE", geometry: GEOMETRY.EXTERNAL_FIELD },
    reaction: { name: "REACTION–DIFFUSION", quantity: "CONCENTRATION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    turing: { name: "TURING PATTERN FORMATION", quantity: "MORPHOGEN CONCENTRATION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    turingfield: { name: "EXTERNAL TURING FIELD", quantity: "MORPHOGEN CONCENTRATION", geometry: GEOMETRY.EXTERNAL_FIELD },
    reactionfield: { name: "EXTERNAL REACTION FIELD", quantity: "EXCITATION", geometry: GEOMETRY.EXTERNAL_FIELD },
    aerodynamics: { name: "AERODYNAMICS", quantity: "MOMENTUM", geometry: GEOMETRY.EXTERNAL_FIELD },
    internalflow: { name: "INTERNAL PIPE FLOW", quantity: "VELOCITY", geometry: GEOMETRY.INTERNAL_DOMAIN },
    seismic: { name: "SHAKE-TABLE DYNAMICS", quantity: "RELATIVE DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    voidcompression: { name: "NEGATIVE-SPACE COMPRESSION", quantity: "COMPRESSIVE LOAD", geometry: GEOMETRY.PROXY_OBJECT },
    voidfracture: { name: "NEGATIVE-SPACE FRACTURE", quantity: "DAMAGE", geometry: GEOMETRY.PROXY_OBJECT },
    structural: { name: "STRUCTURAL MECHANICS", quantity: "COMPRESSIVE LOAD", geometry: GEOMETRY.PROXY_OBJECT },
    fracture: { name: "FRACTURE MECHANICS", quantity: "DAMAGE", geometry: GEOMETRY.PROXY_OBJECT },
    granular: { name: "GRANULAR MECHANICS", quantity: "MASS TRANSFER", geometry: GEOMETRY.INTERNAL_DOMAIN },
    granularflow: { name: "EXTERNAL GRANULAR FLOW", quantity: "MOMENTUM", geometry: GEOMETRY.EXTERNAL_FIELD },
    electrostatics: { name: "ELECTROSTATICS", quantity: "ELECTRIC FIELD", geometry: GEOMETRY.EXTERNAL_FIELD },
    springchain: { name: "ACTUATED SPRING–DAMPER CHAIN", quantity: "DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    optics: { name: "GLASS-NUMERAL OPTICS", quantity: "RAY DIRECTION", geometry: GEOMETRY.EXTERNAL_FIELD },
    opticsfield: { name: "EXTERNAL GLASS OPTICS", quantity: "RAY DIRECTION", geometry: GEOMETRY.EXTERNAL_FIELD },
    pendulums: { name: "COUPLED NUMERAL PENDULUMS", quantity: "ANGULAR DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    foam: { name: "SOAP-FOAM COARSENING", quantity: "BUBBLE COUNT", geometry: GEOMETRY.INTERNAL_DOMAIN },
    magneticfield: { name: "EXTERNAL MAGNETIC FIELD", quantity: "MAGNETIC FIELD", geometry: GEOMETRY.EXTERNAL_FIELD },
    solidification: { name: "DIRECTIONAL SOLIDIFICATION", quantity: "SOLID FRACTION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    solidificationfield: { name: "EXTERNAL SOLIDIFICATION", quantity: "SOLID FRACTION", geometry: GEOMETRY.EXTERNAL_FIELD },
    softvoidcompression: { name: "SOFT NEGATIVE-SPACE COMPRESSION", quantity: "VON MISES STRESS", geometry: GEOMETRY.PROXY_OBJECT },
    softstructural: { name: "SOFT NUMERAL COMPRESSION", quantity: "VON MISES STRESS", geometry: GEOMETRY.PROXY_OBJECT },
    softvoidfracture: { name: "SOFT NEGATIVE-SPACE FRACTURE", quantity: "VON MISES STRESS", geometry: GEOMETRY.PROXY_OBJECT },
    softfracture: { name: "SOFT NUMERAL FRACTURE", quantity: "VON MISES STRESS", geometry: GEOMETRY.PROXY_OBJECT },
    softseismic: { name: "SOFT SHAKE TABLE", quantity: "SHEAR STRESS", geometry: GEOMETRY.PROXY_OBJECT },
    foamfield: { name: "EXTERNAL SOAP-FOAM COARSENING", quantity: "BUBBLE COUNT", geometry: GEOMETRY.EXTERNAL_FIELD },
    plasticpress: { name: "HORIZONTAL HYDRAULIC PRESS", quantity: "ELASTIC DISTORTION", geometry: GEOMETRY.PROXY_OBJECT }
  });
  Object.values(META).forEach(Object.freeze);

  const MODES = Object.freeze(Object.keys(META));
  const DEFAULT_ROTATION = Object.freeze(MODES.filter(mode => mode !== "voidfracture"));

  return Object.freeze({ MODES, DEFAULT_ROTATION, META, GEOMETRY });
});
