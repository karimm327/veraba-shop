-- =====================================================================
-- Chaussettes Varenba (lot de 3 paires) : Blanc / Noir, taille unique
-- À lancer UNE fois sur Aiven, APRÈS migration-accessoires.sql.
-- Prix d'exemple : 14,99 € (1499 centimes) → à ajuster.
-- =====================================================================
INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (23, 'Chaussettes Varenba', 'Lot de 3 paires', 1499, 'CH-VB', 'chaussettes-blanc.webp')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES
  (23, 'Blanc', '#ffffff', 'chaussettes-blanc.webp', 1),
  (23, 'Noir', '#111111', 'chaussettes-noir.webp', 2);

INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT 23, pc.couleur, 'Unique', 5 FROM product_couleurs pc
WHERE pc.product_id = 23
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 23 AND v.couleur = pc.couleur AND v.taille = 'Unique');
