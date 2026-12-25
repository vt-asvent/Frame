-- Las portadas ya no se copian: pasan de Drive a la app (biblioteca.ts). Fuera las copias, que llenaban la base al
-- 82 % de su tope. Quedan las 13 de los destacados de las apps 1.9.4 a 1.9.6, que no están en Drive. Por tandas: juntas
-- son 390 MB.
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
DELETE FROM lore_vistas WHERE id IN (SELECT id FROM lore_vistas WHERE version IS NOT NULL LIMIT 300);
