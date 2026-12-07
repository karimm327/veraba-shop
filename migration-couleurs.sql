-- =====================================================================
-- Un produit par modèle, avec ses couleurs (novembre 2026)
-- À lancer UNE fois sur la base en ligne (Aiven), APRÈS correction-produits.sql.
--   T-shirt Varenba (n° 1)        : Noir, Gris, Orange, Vert, Blanc
--   Sweat à capuche Varenba (n° 10) : Noir, Gris, Kaki
--   Jogging Varenba (n° 11)       : Gris
-- Les anciens produits n° 2 (photo grise) et n° 3 (photo orange) deviennent
-- des couleurs du T-shirt n° 1 : leur stock est déplacé (mêmes numéros de lignes).
-- =====================================================================

CREATE TABLE IF NOT EXISTS product_couleurs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT UNSIGNED NOT NULL,
  couleur VARCHAR(100) NOT NULL,
  hex VARCHAR(7) NOT NULL DEFAULT '#cccccc',
  image VARCHAR(255) NOT NULL,
  ordre INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_produit_couleur (product_id, couleur)
);

-- 1. Le T-shirt n° 1 devient le modèle unique
UPDATE products SET nom = 'T-shirt Varenba', description = 'Coupe oversize', prix = 2299, sku = 'TS-VB', image = '1.png' WHERE id = 1;

-- 2. Le stock des anciens n° 2 et 3 passe sur le n° 1 (AVANT de les supprimer : la suppression efface leur stock)
UPDATE product_variants SET product_id = 1, couleur = 'Gris' WHERE product_id = 2;
UPDATE product_variants SET product_id = 1, couleur = 'Orange' WHERE product_id = 3;
DELETE FROM products WHERE id IN (2, 3);

-- 3. Nouveaux modèles (prix à ajuster si besoin, en centimes)
INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (10, 'Sweat à capuche Varenba', 'Capuche et poche kangourou', 3999, 'SW-VB', 'xx.png'),
  (11, 'Jogging Varenba', 'Coupe droite', 3499, 'JG-VB', 'c.png')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

-- 4. Couleurs de chaque modèle (pastille + photo)
INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES
  (1, 'Noir', '#111111', '1.png', 1),
  (1, 'Gris', '#9a9a9a', '2.png', 2),
  (1, 'Orange', '#f26a1b', '3.png', 3),
  (1, 'Vert', '#1f6b35', '4.png', 4),
  (1, 'Blanc', '#ffffff', '5.png', 5),
  (10, 'Noir', '#111111', 'xx.png', 1),
  (10, 'Gris', '#9a9a9a', 'x.png', 2),
  (10, 'Kaki', '#59613f', 'xxx.png', 3),
  (11, 'Gris', '#9a9a9a', 'c.png', 1);

-- 5. Une ligne de stock pour chaque couleur × taille (5 pièces) si elle n'existe pas encore
INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT pc.product_id, pc.couleur, t.taille, 5
FROM product_couleurs pc
CROSS JOIN (SELECT 'XS' AS taille UNION ALL SELECT 'S' UNION ALL SELECT 'M' UNION ALL SELECT 'L' UNION ALL SELECT 'XL' UNION ALL SELECT 'XXL') t
WHERE NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = pc.product_id AND v.couleur = pc.couleur AND v.taille = t.taille);
