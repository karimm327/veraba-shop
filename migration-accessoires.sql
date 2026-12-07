-- =====================================================================
-- Accessoires en vente : gourde, sac à dos, sacoche (taille unique, 30 €)
-- À lancer UNE fois sur Aiven, APRÈS migration-couleurs-2.sql.
-- =====================================================================
INSERT INTO products (id, nom, description, prix, sku, image) VALUES
  (20, 'Gourde VB', 'Noire · édition limitée', 3000, 'AC-GOURDE', 'gourde-exclu.webp'),
  (21, 'Sac à dos VB', 'Noir · fermeture enroulable', 3000, 'AC-SACDOS', 'sac-exclu.webp'),
  (22, 'Sacoche VB', 'Noir · bandoulière réglable', 3000, 'AC-SACOCHE', 'saccoche-exclu.webp')
ON DUPLICATE KEY UPDATE nom = VALUES(nom);

INSERT IGNORE INTO product_couleurs (product_id, couleur, hex, image, ordre) VALUES
  (20, 'Noir', '#111111', 'gourde-exclu.webp', 1),
  (21, 'Noir', '#111111', 'sac-exclu.webp', 1),
  (22, 'Noir', '#111111', 'saccoche-exclu.webp', 1);

-- Taille unique, 5 pièces chacun
INSERT INTO product_variants (product_id, couleur, taille, stock)
SELECT p.id, 'Noir', 'Unique', 5 FROM products p
WHERE p.id IN (20, 21, 22)
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.taille = 'Unique');
