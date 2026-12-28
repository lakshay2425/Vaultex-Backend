import { suggestedTransactionRepository } from "../repositories/suggested-transaction.js";
import { transactionRepository } from "../repositories/transaction.js";

export const listSuggestedService = (userId) =>
  suggestedTransactionRepository.findForUser(userId);

export const createSuggestedService = (input) =>
  suggestedTransactionRepository.createForUser(input);

export const updateSuggestedService = (input) =>
  suggestedTransactionRepository.updateForUser(input);

export const deleteSuggestedService = (input) =>
  suggestedTransactionRepository.deleteForUser(input);

export const useSuggestedService = (input) =>
  transactionRepository.createFromSuggested(input);
