// Made-up enquiries for trying the voice assistant. Nothing here is a real client,
// nothing is saved, and nothing is sent. WhatsApp replaces this list later.

export interface Enquiry {
  id: string;
  name: string;
  message: string;
  /** The reply that was "sent" in practice. */
  reply?: string;
}

export interface Draft {
  id: string;
  enquiryId: string;
  english: string;
  hindi: string;
}

export const practiceEnquiries: Enquiry[] = [
  { id: 'p1', name: 'Priya', message: 'Hi, what is the price for bridal makeup on 14 February? Do you also do a trial?' },
  { id: 'p2', name: 'Anjali', message: 'Hello mam, I want to join the makeup course. When does the next batch start and can I pay the fees in instalments?' },
  { id: 'p3', name: 'Ritika', message: 'My engagement is on 22 January at 6 pm. Can you do makeup and hair for me, my mother and my two sisters? Please share the total.' },
];
