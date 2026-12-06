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
    wave: { name: "WAVE PROPAGATION", quantity: "DISPLACEMENT", geometry: GEOMETRY.INTERNAL_DOMAIN },
    wavescattering: { name: "WAVE SCATTERING", quantity: "ACOUSTIC PRESSURE", geometry: GEOMETRY.EXTERNAL_FIELD },
    reaction: { name: "REACTION–DIFFUSION", quantity: "CONCENTRATION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    reactionfield: { name: "EXTERNAL REACTION FIELD", quantity: "EXCITATION", geometry: GEOMETRY.EXTERNAL_FIELD },
    orbital: { name: "ORBITAL MECHANICS", quantity: "SPECIFIC ENERGY", geometry: GEOMETRY.EXTERNAL_FIELD },
    aerodynamics: { name: "AERODYNAMICS", quantity: "MOMENTUM", geometry: GEOMETRY.EXTERNAL_FIELD },
    internalflow: { name: "INTERNAL PIPE FLOW", quantity: "VELOCITY", geometry: GEOMETRY.INTERNAL_DOMAIN },
    seismic: { name: "SHAKE-TABLE DYNAMICS", quantity: "RELATIVE DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    voidcompression: { name: "NEGATIVE-SPACE COMPRESSION", quantity: "COMPRESSIVE LOAD", geometry: GEOMETRY.PROXY_OBJECT },
    voidfracture: { name: "NEGATIVE-SPACE FRACTURE", quantity: "DAMAGE", geometry: GEOMETRY.PROXY_OBJECT },
    structural: { name: "STRUCTURAL MECHANICS", quantity: "COMPRESSIVE LOAD", geometry: GEOMETRY.PROXY_OBJECT },
    fracture: { name: "FRACTURE MECHANICS", quantity: "DAMAGE", geometry: GEOMETRY.PROXY_OBJECT },
    granular: { name: "GRANULAR MECHANICS", quantity: "MASS TRANSFER", geometry: GEOMETRY.INTERNAL_DOMAIN },
    granularflow: { name: "EXTERNAL GRANULAR FLOW", quantity: "MOMENTUM", geometry: GEOMETRY.EXTERNAL_FIELD },
    electrostatics: { name: "ELECTROSTATICS", quantity: "POTENTIAL", geometry: GEOMETRY.EXTERNAL_FIELD },
    springchain: { name: "ACTUATED SPRING–DAMPER CHAIN", quantity: "DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    optics: { name: "GLASS-NUMERAL OPTICS", quantity: "RAY DIRECTION", geometry: GEOMETRY.EXTERNAL_FIELD },
    pendulums: { name: "COUPLED NUMERAL PENDULUMS", quantity: "ANGULAR DISPLACEMENT", geometry: GEOMETRY.PROXY_OBJECT },
    magnetism: { name: "MAGNETIC HYSTERESIS", quantity: "MAGNETIZATION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    foam: { name: "SOAP-FOAM COARSENING", quantity: "BUBBLE COUNT", geometry: GEOMETRY.INTERNAL_DOMAIN },
    magneticfield: { name: "EXTERNAL MAGNETIC FIELD", quantity: "STRAY FIELD", geometry: GEOMETRY.EXTERNAL_FIELD },
    solidification: { name: "DIRECTIONAL SOLIDIFICATION", quantity: "SOLID FRACTION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    solidificationfield: { name: "EXTERNAL SOLIDIFICATION", quantity: "SOLID FRACTION", geometry: GEOMETRY.EXTERNAL_FIELD },
    waveguide: { name: "NUMERAL WAVEGUIDE", quantity: "TOTAL INTERNAL REFLECTION", geometry: GEOMETRY.INTERNAL_DOMAIN },
    softvoidcompression: { name: "SOFT NEGATIVE-SPACE COMPRESSION", quantity: "AXIAL STRAIN", geometry: GEOMETRY.PROXY_OBJECT },
    softstructural: { name: "SOFT NUMERAL COMPRESSION", quantity: "AXIAL STRAIN", geometry: GEOMETRY.PROXY_OBJECT },
    softvoidfracture: { name: "SOFT NEGATIVE-SPACE FRACTURE", quantity: "OPEN INTERFACE", geometry: GEOMETRY.PROXY_OBJECT },
    softfracture: { name: "SOFT NUMERAL FRACTURE", quantity: "OPEN INTERFACE", geometry: GEOMETRY.PROXY_OBJECT },
    softseismic: { name: "SOFT SHAKE TABLE", quantity: "SHEAR STRAIN", geometry: GEOMETRY.PROXY_OBJECT }
  });
  Object.values(META).forEach(Object.freeze);

  return Object.freeze({ MODES: Object.freeze(Object.keys(META)), META, GEOMETRY });
});
