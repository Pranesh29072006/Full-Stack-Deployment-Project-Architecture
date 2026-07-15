import express from "express";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import { initialProducts } from "./src/data/products";
import { Product, Review } from "./src/types";

// Load environment variables
dotenv.config();

const app = express();
const PORT = 3000;

// In-memory product state to allow review adding and description boosting
let products: Product[] = [...initialProducts];

// Parse JSON bodies
app.use(express.json());

// Initialize Google GenAI client lazily to avoid crashes if API key is missing
let aiClient: GoogleGenAI | null = null;
function getAiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY environment variable is required. Please set it in the Secrets panel (Settings > Secrets).");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

// ==========================================
// API ROUTES
// ==========================================

// Get all products
app.get("/api/products", (req, res) => {
  const { category, search } = req.query;
  let filtered = [...products];

  if (category && category !== "All") {
    filtered = filtered.filter(p => p.category.toLowerCase() === (category as string).toLowerCase());
  }

  if (search) {
    const q = (search as string).toLowerCase();
    filtered = filtered.filter(p => 
      p.name.toLowerCase().includes(q) || 
      p.tagline.toLowerCase().includes(q) || 
      p.description.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q)
    );
  }

  res.json(filtered);
});

// Get a single product
app.get("/api/products/:id", (req, res) => {
  const product = products.find(p => p.id === req.params.id);
  if (!product) {
    return res.status(404).json({ error: "Product not found" });
  }
  res.json(product);
});

// Post a review for a product
app.post("/api/products/:id/reviews", (req, res) => {
  const { userName, rating, comment } = req.body;
  if (!userName || !rating || !comment) {
    return res.status(400).json({ error: "Name, rating, and comment are required." });
  }

  const productIdx = products.findIndex(p => p.id === req.params.id);
  if (productIdx === -1) {
    return res.status(404).json({ error: "Product not found" });
  }

  const newReview: Review = {
    id: `rev-${Date.now()}`,
    userName,
    rating: Number(rating),
    comment,
    date: new Date().toISOString().split("T")[0]
  };

  const product = products[productIdx];
  const updatedReviews = [newReview, ...product.reviews];
  
  // Recalculate average rating
  const totalRating = updatedReviews.reduce((sum, r) => sum + r.rating, 0);
  const avgRating = Number((totalRating / updatedReviews.length).toFixed(1));

  products[productIdx] = {
    ...product,
    reviews: updatedReviews,
    reviewsCount: updatedReviews.length,
    rating: avgRating
  };

  res.status(201).json(products[productIdx]);
});

// AI Endpoint: Smart Product Assistant Chatbot
app.post("/api/ai/assistant", async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: "Messages array is required." });
  }

  try {
    const ai = getAiClient();

    // Contextualize Gemini with the entire Aura Market product catalog.
    // This allows it to make 100% accurate product recommendations and answer specs.
    const catalogBrief = products.map(p => ({
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      price: p.price,
      category: p.category,
      rating: p.rating,
      stock: p.stock,
      features: p.features,
      colors: p.colors.map(c => c.name).join(", ")
    }));

    const systemInstruction = `You are "Aura Stylist", the premium intelligent E-Commerce Assistant for Aura Market.
Your goal is to guide shoppers, answer product questions with 100% accuracy, and suggest items based on their lifestyle.
Aura Market Catalog:
${JSON.stringify(catalogBrief, null, 2)}

Rules:
1. Always be elegant, helpful, and highly professional.
2. Rely ONLY on the product details provided in the catalog brief above. Never hallucinate products that do not exist in Aura Market.
3. Recommend specific products by mentioning their exact names and prices.
4. If appropriate, return a list of suggested product IDs as structured data. At the very end of your response, if you recommended any product, add a block of JSON formatted EXACTLY as:
   [SUGGESTIONS] ["prod-1", "prod-2"]
   where you list the relevant product IDs so the user can click them directly. Place this tag on a new line. Do not wrap the JSON block in markdown code blocks.
5. If a shopper asks for a recommendation (e.g. for travel, sound, comfort, coffee, wellness), match their needs with our products:
   - Headphones (prod-1): premium sound, ANC, music lovers.
   - Smartwatch (prod-2): health tracking, AMOLED, tech lovers.
   - Hoodie (prod-3): travel, merino wool comfort, active warmth.
   - Backpack (prod-4): anti-theft security, laptop workspace, commuting.
   - Pour-Over (prod-5): coffee enthusiasts, morning routine, ceramic craftsmanship.
   - Humidifier (prod-6): dry skin, aromatherapy, silent sleep environment.
   - Massage Gun (prod-7): deep tissue recovery, athletic soreness relief.
   - HEPA Purifier (prod-8): summer allergy relief, silent air cleaning.
6. Support comparing multiple products if the user requests comparisons.`;

    // Map history to Google GenAI structure:
    // role: 'user' | 'model'
    // parts: [{ text: '...' }]
    const contents = messages.map((m: any) => ({
      role: m.sender === "user" ? "user" : "model",
      parts: [{ text: m.text }]
    }));

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents,
      config: {
        systemInstruction,
        temperature: 0.7
      }
    });

    const replyText = response.text || "I apologize, but I am unable to formulate a response at this moment.";
    res.json({ text: replyText });

  } catch (error: any) {
    console.error("AI Assistant Error:", error);
    // Graceful fallback for missing or failing API key so the user can still experience the app
    const isKeyError = error.message && (error.message.includes("GEMINI_API_KEY") || error.message.includes("API key"));
    
    if (isKeyError) {
      res.json({
        text: "✨ [AI Assistant demo mode] I'm running in offline demonstration mode because your GEMINI_API_KEY is not yet set in **Settings > Secrets**. In a real deployment, I will guide you elegantly through our high-performance products!\n\n**Here's a demo suggestion:** If you're a traveler, I highly recommend our **Kovert Merino Hoodie** ($139.99) and the **Luminal Anti-Theft Pack** ($119.99) for safe, comfortable commuting.",
        isDemo: true
      });
    } else {
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  }
});

// AI Endpoint: Interactive Product Comparison Engine
app.post("/api/ai/compare", async (req, res) => {
  const { productIds } = req.body;
  if (!productIds || !Array.isArray(productIds) || productIds.length < 2) {
    return res.status(400).json({ error: "Please select at least two products to compare." });
  }

  const selectedProducts = products.filter(p => productIds.includes(p.id));
  if (selectedProducts.length === 0) {
    return res.status(404).json({ error: "Selected products not found." });
  }

  try {
    const ai = getAiClient();

    const prompt = `Perform a high-end structural comparative analysis between the following products:
${JSON.stringify(selectedProducts, null, 2)}

Provide the comparison in structured JSON with the following schema:
{
  "summary": "High-level summary of the comparison",
  "comparisonPoints": [
    {
      "aspect": "e.g. Ergonomics, Battery Life, Portability, Value",
      "findings": "Analytical comparison detail between the products"
    }
  ],
  "recommendations": [
    {
      "productId": "ID of the product",
      "bestFor": "Who should buy this specific product"
    }
  ],
  "verdict": "The final designer's advice or purchasing decision guideline."
}`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          required: ["summary", "comparisonPoints", "recommendations", "verdict"],
          properties: {
            summary: { type: Type.STRING },
            comparisonPoints: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                required: ["aspect", "findings"],
                properties: {
                  aspect: { type: Type.STRING },
                  findings: { type: Type.STRING }
                }
              }
            },
            recommendations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                required: ["productId", "bestFor"],
                properties: {
                  productId: { type: Type.STRING },
                  bestFor: { type: Type.STRING }
                }
              }
            },
            verdict: { type: Type.STRING }
          }
        }
      }
    });

    if (response.text) {
      const data = JSON.parse(response.text.trim());
      res.json(data);
    } else {
      throw new Error("No response text from comparison model.");
    }

  } catch (error: any) {
    console.error("AI Comparison Error:", error);
    // Fallback if API key is missing or failed
    const sampleComparison = {
      summary: "Comparison of features (Demo Mode - Setup your GEMINI_API_KEY for dynamic AI comparison)",
      comparisonPoints: [
        {
          aspect: "Category & Pricing",
          findings: selectedProducts.map(p => `${p.name}: $${p.price} (${p.category})`).join(" vs ")
        },
        {
          aspect: "Rating & Popularity",
          findings: selectedProducts.map(p => `${p.name} has a rating of ${p.rating}/5 from ${p.reviewsCount} shoppers.`).join(" vs ")
        },
        {
          aspect: "Target Use Cases",
          findings: selectedProducts.map(p => `${p.name} focuses on: ${p.features[0]}`).join(" and ")
        }
      ],
      recommendations: selectedProducts.map(p => ({
        productId: p.id,
        bestFor: `Shoppers seeking ${p.tagline}`
      })),
      verdict: "Both options represent peak craftsmanship in their respective domains. Choose based on your primary lifestyle requirements."
    };
    res.json(sampleComparison);
  }
});

// AI Endpoint: Description Booster (helps content managers optimize product descriptors)
app.post("/api/ai/boost-description", async (req, res) => {
  const { productId, tone } = req.body;
  const product = products.find(p => p.id === productId);
  if (!product) {
    return res.status(404).json({ error: "Product not found" });
  }

  try {
    const ai = getAiClient();

    const prompt = `Enhance and boost the following product description to be incredibly compelling, SEO-optimized, and premium.
Product Name: ${product.name}
Current Tagline: ${product.tagline}
Current Description: ${product.description}
Key Features: ${product.features.join(", ")}
Target Tone: ${tone || "luxurious and professional"}

Format your response in structured JSON with the following format:
{
  "boostedTagline": "A super elegant, punchy, high-conversion tagline",
  "boostedDescription": "A captivating, beautiful, paragraph of description",
  "seoKeywords": ["keyword1", "keyword2", "keyword3"]
}`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          required: ["boostedTagline", "boostedDescription", "seoKeywords"],
          properties: {
            boostedTagline: { type: Type.STRING },
            boostedDescription: { type: Type.STRING },
            seoKeywords: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            }
          }
        }
      }
    });

    if (response.text) {
      const data = JSON.parse(response.text.trim());
      // Save boosted product data in memory for this session!
      const idx = products.findIndex(p => p.id === productId);
      if (idx !== -1) {
        products[idx] = {
          ...products[idx],
          tagline: data.boostedTagline,
          description: data.boostedDescription
        };
      }
      res.json(data);
    } else {
      throw new Error("No response text from booster model.");
    }

  } catch (error: any) {
    console.error("AI Description Booster Error:", error);
    // Simple fallback
    const sampleBoosted = {
      boostedTagline: `✨ [Boosted] ${product.tagline}`,
      boostedDescription: `Premium, refined, and meticulously engineered. ${product.description} Crafted with an absolute focus on details to enrich your daily routine. (Demo Mode)`,
      seoKeywords: [product.category.toLowerCase(), "premium", "performance", "craftsmanship"]
    };
    res.json(sampleBoosted);
  }
});


// ==========================================
// VITE AND STATIC SERVING
// ==========================================

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    // Mount Vite Dev Server middleware for dynamic compilation and HMR
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Serve static files in production
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Server] Aura Market active on http://0.0.0.0:${PORT}`);
  });
}

startServer();
