-- =====================================================================
-- T-shirt : Noir / Gris / Blanc au choix ; Orange et Vert deviennent des produits à part
-- À lancer UNE fois sur Aiven, APRÈS migration-couleurs.sql.
-- =====================================================================

INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (12, 'T-shirt Varenba Orange', 'Édition couleur · coupe oversize', 2299, 'TS-VB-OR', '3.png'),
  (13, 'T-shirt Varenba Vert', 'Édition couleur · coupe oversize', 2299, 'TS-VB-VE', '4.png')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

-- Le stock orange et vert du T-shirt n° 1 passe sur les nouveaux produits (mêmes lignes, rien n'est perdu)
UPDATE product_variants SET product_id = 12 WHERE product_id = 1 AND couleur = 'Orange';
UPDATE product_variants SET product_id = 13 WHERE product_id = 1 AND couleur = 'Vert';
UPDATE product_couleurs SET product_id = 12, ordre = 1 WHERE product_id = 1 AND couleur = 'Orange';
UPDATE product_couleurs SET product_id = 13, ordre = 1 WHERE product_id = 1 AND couleur = 'Vert';

-- Ordre des couleurs du T-shirt de base
UPDATE product_couleurs SET ordre = 1 WHERE product_id = 1 AND couleur = 'Noir';
UPDATE product_couleurs SET ordre = 2 WHERE product_id = 1 AND couleur = 'Gris';
UPDATE product_couleurs SET ordre = 3 WHERE product_id = 1 AND couleur = 'Blanc';
UPDATE products SET description = 'Coupe oversize · 3 couleurs' WHERE id = 1;
