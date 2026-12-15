about:debugging#/runtime/this-firefox

Cómo rellenar los 3 campos de «OpenAI / compatible»

En OpenRouter la URL base es siempre la misma para todos los modelos; el modelo va únicamente en el segundo campo:

    Primer campo (API key): tu clave de OpenRouter (sk-or-v1-...).

    Segundo campo (Modelo): meta/muse-ember-1.1:free (si ese modelo concreto te diera error de cuota o no estuviera activo en la API, pon openrouter/free, que enruta automáticamente a cualquier modelo gratuito disponible en ese momento).

    Tercer campo (URL base):
    Plaintext

    https://openrouter.ai/api/v1

(Recuerda también seleccionar OpenAI / compatible en el desplegable Proveedor principal de arriba si quieres usarlo antes que Gemini, o dejar Gemini como principal con la casilla de respaldo activada.)
