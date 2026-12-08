// Firebase project for cloud drill sync. These values identify the project;
// they are not secrets. Access is controlled by the Firestore security rules
// (each signed-in user can only reach users/<their uid>/…) and by the list of
// authorized domains for Google sign-in.
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyB-ONjqxJYjF-Q7LpCvnIJWVt5-WAGu1Os',
  authDomain: 'pongbot-c5c64.firebaseapp.com',
  projectId: 'pongbot-c5c64',
  storageBucket: 'pongbot-c5c64.firebasestorage.app',
  messagingSenderId: '1082839618315',
  appId: '1:1082839618315:web:ea777059a65b008e13480e',
};

export const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';
