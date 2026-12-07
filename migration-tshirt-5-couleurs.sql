-- =====================================================================
-- T-shirt Varenba : Orange et Vert redeviennent des couleurs du T-shirt n° 1
-- (une seule carte, 5 couleurs au choix). À lancer UNE fois sur Aiven,
-- APRÈS migration-sweat-signature.sql.
-- =====================================================================
-- 1. Le stock et les couleurs reviennent sur le n° 1 (AVANT de supprimer 12 et 13 : la suppression efface leur stock)
UPDATE product_variants SET product_id = 1 WHERE product_id IN (12, 13);
UPDATE product_couleurs SET product_id = 1, ordre = 4 WHERE product_id = 12;
UPDATE product_couleurs SET product_id = 1, ordre = 5 WHERE product_id = 13;
UPDATE IGNORE product_photos SET product_id = 1 WHERE product_id IN (12, 13);
-- 2. Les avis éventuels suivent (sauf si le client avait déjà noté le T-shirt)
UPDATE IGNORE avis SET product_id = 1 WHERE product_id IN (12, 13);
DELETE FROM avis WHERE product_id IN (12, 13);
-- 3. Les anciens produits séparés disparaissent
DELETE FROM products WHERE id IN (12, 13);
UPDATE products SET description = 'Coupe oversize · 5 couleurs' WHERE id = 1;
