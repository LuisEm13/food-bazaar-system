import { createContext, useContext } from 'react';
export const BazaarContext = createContext(null);
export const useBazaar = () => useContext(BazaarContext);
