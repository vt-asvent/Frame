-- Las activaciones que acababan en plena convocatoria de noviembre de 2027 valen hasta que termine (lore-acceso.ts, hastaCuando).
UPDATE lore_accesos SET expires = 1827637200000 WHERE expires >= 1823558400000 AND expires < 1827637200000;
