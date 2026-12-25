-- Los permisos de los chats pasan al relé de cada cuenta (relay.ts): de la base
-- solo queda el código que muestra Frame, con la generación de permisos en que
-- se pidió, y qué cuentas tienen algo en su relé, para poder limpiarlo cuando
-- la cuenta se elimina (cuenta.ts).
--
-- `clients`, `grants` y `sessions` ya no se usan; se quedan por si hubiera que
-- volver a la versión anterior.
ALTER TABLE pairings ADD COLUMN gen INTEGER NOT NULL DEFAULT 0;
CREATE TABLE cuentas (owner TEXT PRIMARY KEY) WITHOUT ROWID;
