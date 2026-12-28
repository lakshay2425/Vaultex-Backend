import { occasionRepository } from "../repositories/occasion.js";

export const listOccasionsService = (input) =>
  occasionRepository.listForUser(input);

export const getOccasionService = (input) =>
  occasionRepository.detailForUser(input);

export const availableTransactionsService = (input) =>
  occasionRepository.availableForUser(input);

export const createOccasionService = (input) =>
  occasionRepository.createForUser(input);

export const updateOccasionService = (input) =>
  occasionRepository.updateForUser(input);

export const deleteOccasionService = (input) =>
  occasionRepository.deleteForUser(input);

export const addEntriesService = (input) =>
  occasionRepository.addEntries(input);

export const removeEntryService = (input) =>
  occasionRepository.removeEntry(input);
