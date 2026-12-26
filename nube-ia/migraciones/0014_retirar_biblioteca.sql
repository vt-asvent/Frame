-- Quien apaga o desinstala la Biblioteca retira su permiso: su activación se borra al mes, si ningún otro equipo suyo la usa.
ALTER TABLE lore_accesos ADD COLUMN retirada INTEGER;
