import { useState } from 'react';

const useDynamicAttributes = (value, onChange) => {
    // Existing dishes use their menu values. New dishes keep a local draft.
    const [draft, setDraft] = useState({});
    const attributes = onChange ? value || {} : draft;
    const setAttributes = onChange
        ? next => onChange(typeof next === 'function' ? next(attributes) : next)
        : setDraft;

    const [currentAttribute, setCurrentAttribute] = useState('');
    const [currentVariation, setCurrentVariation] = useState({ type: '', price: '' });
    const [priceFormatError, setPriceFormatError] = useState(null);

    const addOrUpdateAttributeVariation = () => {
        // console.log("currentVariation")
        // console.log(JSON.stringify(currentVariation))
        // console.log(JSON.stringify(attributes))
        let trimmedAttribute = currentAttribute.trim();
        const trimmedVariationType = currentVariation.type.trim();
        if (trimmedAttribute === '') {
            trimmedAttribute = "Option"
        }
        if (trimmedVariationType === '') {
            setPriceFormatError('Attribute and variation type cannot be empty.');
            return;
        }

        let enteredPrice = String(currentVariation.price).trim();
        const validFormat = /^[-]?\d+(\.\d{1,2})?$/.test(enteredPrice);
        if (enteredPrice === "") {
            enteredPrice = 0;
        }
        else if (!validFormat) {
            setPriceFormatError('Invalid price format. Use: 1.2, 1.23, -2.3, etc.');
            return;
        }

        setAttributes(prev => {
            const updatedAttributes = { ...prev };
            const newVariation = { type: trimmedVariationType, price: parseFloat(enteredPrice) };

            const group = prev[trimmedAttribute] || { isSingleSelected: false, variations: [] };
            const variations = [...group.variations];
            updatedAttributes[trimmedAttribute] = { ...group, variations };

            const variationIndex = variations.findIndex(v => v.type === trimmedVariationType);
            if (variationIndex === -1) {
                variations.push(newVariation);//push
            } else {
                variations[variationIndex] = newVariation;//set new
            }

            return updatedAttributes;
        });

        setCurrentAttribute('');
        setCurrentVariation({ type: '', price: '' });
    };

    const deleteVariation = (attributeName, index) => {
        console.log("deleteVariation")

        setAttributes(prev => {
            const updatedAttributes = { ...prev };
            if (updatedAttributes[attributeName]) {
                const group = prev[attributeName];
                const variations = group.variations.filter((_, i) => i !== index);
                updatedAttributes[attributeName] = { ...group, variations };
                if (variations.length === 0) {
                    delete updatedAttributes[attributeName];
                }
            }
            return updatedAttributes;
        });
    };

    const deleteAttribute = (attributeName) => {
        console.log("deleteAttribute")

        setAttributes(prev => {
            const updatedAttributes = { ...prev };
            delete updatedAttributes[attributeName];
            return updatedAttributes;
        });
    };

    const toggleMultiSelect = (attributeName, singleSelect) => {
        console.log("toggleMultiSelect")
        setAttributes(prev => {
            const updatedAttributes = { ...prev };
            if (updatedAttributes[attributeName]) {
                updatedAttributes[attributeName] = { ...prev[attributeName], isSingleSelected: singleSelect };
            }
            return updatedAttributes;
        });
    };
    const resetAttributes = (customValue = {}) => {
        if (Object.keys(customValue).length !== 0) {
            console.log("inittt2");
            console.log(customValue);
        }
        setAttributes(customValue);
    };

    return {
        attributes,
        currentAttribute,
        setCurrentAttribute,
        currentVariation,
        setCurrentVariation,
        priceFormatError,
        addOrUpdateAttributeVariation,
        deleteVariation,
        deleteAttribute,
        toggleMultiSelect,
        resetAttributes, // Expose the reset function

    };
};

export default useDynamicAttributes;
