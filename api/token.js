import { createLiveEphemeralToken } from '../lib/createToken.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const data = await createLiveEphemeralToken();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(data);
  } catch (err) {
    console.error('Token error:', err);
    return res.status(500).json({ error: 'Impossible d’initialiser la session vocale.' });
  }
}
