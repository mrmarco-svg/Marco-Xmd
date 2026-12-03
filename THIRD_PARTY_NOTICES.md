# Notices des composants tiers

## MediaPipe Image Segmenter

MARCO-XMD distribue `@mediapipe/tasks-vision` version `1.2.3` sous licence Apache License 2.0. Le modèle MediaPipe Selfie Segmentation est également fourni sous Apache License 2.0. Le texte complet de licence est disponible dans [`frontend/public/licenses/mediapipe-apache-2.0.txt`](frontend/public/licenses/mediapipe-apache-2.0.txt) et depuis la page publique de l’outil.

Le modèle utilisé est `image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite`, fourni par Google MediaPipe. Sa fiche modèle décrit une segmentation personne/arrière-plan conçue pour les portraits. Source : [fiche modèle officielle](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Selfie%20Segmentation.pdf). SHA-256 du fichier committé : `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b`.

L’inférence s’exécute dans le navigateur et les images choisies ne sont pas envoyées aux serveurs MARCO-XMD. Le moteur WebAssembly est servi localement par le service; les limites de la segmentation de portraits sont affichées dans l’interface.
